import { describe, expect, it } from 'vitest';
import type { Segment } from '@listening/contracts';
import {
  countReviewSentences,
  deleteTranscriptSegments,
  rowRange,
  estimateReviewRowHeight,
  filterReviewSentences,
  mergeTranscriptSegment,
  patchTranscriptSegment,
  previewSentenceReplacement,
  reconcileTranscriptBlanks,
  splitOffsetAtTime,
  suggestTranslationSplit,
  splitTranscriptSegment,
  virtualWindow,
  type ReviewSentence,
} from './review-logic';
import type { EditableTranscriptSegment } from './review-workspace-types';

function sentence(id: string, text: string, state: ReviewSentence['reviewState']): ReviewSentence {
  const source: Segment = {
    id,
    revisionId: 'revision',
    ordinal: Number(id.replace(/\D/gu, '')) || 1,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs: 0,
    timeEndMs: 2000,
    alignmentStatus: state === 'confirmed' ? 'manual' : 'needs_review',
    excludedFromExercises: false,
    createdAt: '2026-10-30T00:00:00.000Z',
  };
  return {
    id,
    ordinal: source.ordinal,
    text,
    startMs: 0,
    endMs: 2000,
    excluded: false,
    source,
    translation: '',
    reviewMessage: null,
    reviewState: state,
    sourceLabel: '导入',
  };
}

function editable(
  id: string,
  text: string,
  startMs: number,
  endMs: number,
): EditableTranscriptSegment {
  const source: Segment = {
    id,
    revisionId: 'revision',
    ordinal: 0,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs: startMs,
    timeEndMs: endMs,
    alignmentStatus: 'aligned',
    excludedFromExercises: false,
    createdAt: '2026-10-30T00:00:00.000Z',
  };
  return { id, text, startMs, endMs, excluded: false, source };
}

describe('transcript workspace review logic', () => {
  it('deletes a sentence and activates its neighbour, but never the last sentence', () => {
    const rows = [
      editable('segment_1', 'One.', 0, 1000),
      editable('segment_2', 'Two.', 1000, 2000),
      editable('segment_3', 'Three.', 2000, 3000),
    ];
    expect(deleteTranscriptSegments(rows, ['segment_2'])).toEqual({
      segments: [rows[0], rows[2]],
      activeId: 'segment_3',
      deleted: 1,
    });
    expect(deleteTranscriptSegments(rows, ['segment_3'])?.activeId).toBe('segment_2');
    expect(deleteTranscriptSegments(rows, ['segment_1', 'segment_3'])).toEqual({
      segments: [rows[1]],
      activeId: 'segment_2',
      deleted: 2,
    });
    expect(deleteTranscriptSegments(rows, ['segment_2', 'segment_3'])?.activeId).toBe('segment_1');
    expect(deleteTranscriptSegments(rows, ['missing'])).toBeNull();
    expect(
      deleteTranscriptSegments(
        rows,
        rows.map((row) => row.id),
      ),
    ).toBeNull();
  });

  it('selects a row range in list order from either end', () => {
    const order = ['a', 'b', 'c', 'd'];
    expect(rowRange(order, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(rowRange(order, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(rowRange(order, 'gone', 'c')).toEqual(['c']);
    expect(rowRange(order, 'a', 'gone')).toEqual([]);
  });

  it('counts unresolved sentences consistently with the pending filter', () => {
    const rows = [
      sentence('segment_1', 'Ready.', 'confirmed'),
      sentence('segment_2', 'Listen again.', 'low-confidence'),
      sentence('segment_3', 'Missing time.', 'problem'),
    ];
    expect(countReviewSentences(rows)).toEqual({
      all: 3,
      pending: 2,
      lowConfidence: 1,
      problems: 1,
      confirmed: 1,
    });
    expect(filterReviewSentences(rows, 'pending', '')).toHaveLength(2);
  });

  it('previews only exact literal replacements and leaves metadata out', () => {
    const rows = [sentence('segment_1', 'The old device.', 'pending')];
    expect(previewSentenceReplacement(rows, 'old', 'new')).toEqual([
      {
        id: 'segment_1',
        ordinal: 1,
        before: 'The old device.',
        after: 'The new device.',
        occurrences: 1,
      },
    ]);
  });

  it('splits and merges a sentence without losing its source lineage', () => {
    const original = [editable('segment_1', 'One two three four.', 0, 8000)];
    const split = splitTranscriptSegment(original, 'segment_1', 4000);
    expect(split).not.toBeNull();
    expect(split!.segments).toHaveLength(2);
    expect(split!.segments[0]!.text).toContain('One two');
    expect(split!.segments[1]!.originSegmentId).toBe('segment_1');
    expect(split!.segments[1]!.splitAtOffset).toBeGreaterThan(0);
    const merged = mergeTranscriptSegment(split!.segments, 'segment_1', 'next');
    expect(merged?.segments).toHaveLength(1);
    expect(merged?.segments[0]?.mergedSourceIds).toHaveLength(2);
    expect(merged?.segments[0]?.text).toBe('One two three four.');
  });

  it('proposes translation cuts at nearby punctuation and flags a missing second half', () => {
    expect(suggestTranslationSplit('这是前半句，这是后半句。', 'One two.', 'Three four.')).toEqual({
      first: '这是前半句，',
      second: '这是后半句。',
    });
    expect(suggestTranslationSplit('没有标点的译文', 'One two.', 'Three four.')).toBeNull();

    const translated = {
      ...editable('segment_1', 'One two three four.', 0, 8000),
      translationDraft: '这是前半句，这是后半句。',
    };
    const split = splitTranscriptSegment([translated], translated.id, 4000)!;
    expect(split.translationSuggestion).toEqual({ first: '这是前半句，', second: '这是后半句。' });
    expect(split.segments[0]).toMatchObject({
      translationDraft: '这是前半句，这是后半句。',
    });
    expect(split.segments[1]).toMatchObject({
      translationDraft: '',
      translationNeedsReview: true,
    });

    const source = {
      ...editable('segment_1', 'One two three four.', 0, 8000),
      translationDraft: '没有标点的译文',
    };
    const splitWithoutPunctuation = splitTranscriptSegment([source], source.id, 4000)!;
    expect(splitWithoutPunctuation.segments[0]).toMatchObject({
      translationDraft: '没有标点的译文',
    });
    expect(splitWithoutPunctuation.segments[1]).toMatchObject({
      translationDraft: '',
      translationNeedsReview: true,
    });
  });

  it('keeps merged translation order and missing-translation state', () => {
    const first = { ...editable('segment_1', 'One two.', 0, 4000), translationDraft: '第一句' };
    const second = {
      ...editable('segment_2', 'Three four.', 4000, 8000),
      translationDraft: '第二句。',
    };
    const merged = mergeTranscriptSegment([first, second], first.id, 'next');
    expect(merged?.segments[0]).toMatchObject({
      text: 'One two. Three four.',
      translationDraft: '第一句第二句。',
      translationNeedsReview: false,
    });

    const missing = mergeTranscriptSegment(
      [first, { ...second, translationDraft: '', translationNeedsReview: true }],
      first.id,
      'next',
    );
    expect(missing?.segments[0]).toMatchObject({
      translationDraft: '第一句',
      translationNeedsReview: true,
    });

    const exact = mergeTranscriptSegment(
      [
        { ...first, translationDraft: '第一句 ' },
        { ...second, translationDraft: ' 第二句' },
      ],
      first.id,
      'next',
    );
    expect(exact?.segments[0]?.translationDraft).toBe('第一句  第二句');

    const untranslated = mergeTranscriptSegment(
      [
        { ...editable('segment_1', 'One two.', 0, 4000), translationDraft: '' },
        { ...editable('segment_2', 'Three four.', 4000, 8000), translationDraft: '' },
      ],
      'segment_1',
      'next',
    );
    expect(untranslated?.segments[0]?.translationNeedsReview).toBeFalsy();

    const sourcePendingSegment = editable('segment_1', 'One two.', 0, 4000);
    const sourcePending = mergeTranscriptSegment(
      [
        {
          ...sourcePendingSegment,
          source: { ...sourcePendingSegment.source, translationNeedsReview: true },
          translationDraft: '',
        },
        { ...editable('segment_2', 'Three four.', 4000, 8000), translationDraft: '' },
      ],
      'segment_1',
      'next',
    );
    expect(sourcePending?.segments[0]?.translationNeedsReview).toBe(true);
  });

  it('keeps blank answer ranges through split, merge, undo and edited text', () => {
    const original = [editable('segment_1', 'One two three four.', 0, 8000)];
    const blank = {
      segmentId: 'segment_1',
      startOffset: 8,
      endOffset: 13,
      answer: 'three',
      acceptedAnswers: ['3'],
    };
    const split = splitTranscriptSegment(original, 'segment_1', 4000)!;
    const afterSplit = reconcileTranscriptBlanks(original, split.segments, [blank]);
    expect(afterSplit.blanks[0]?.segmentId).toBe(split.activeId);
    expect(afterSplit.blanks[0]?.startOffset).toBe(0);
    expect(afterSplit.droppedCount).toBe(0);

    const restored = reconcileTranscriptBlanks(split.segments, original, afterSplit.blanks);
    expect(restored.blanks).toEqual([blank]);

    const two = [
      editable('segment_1', 'One two.', 0, 4000),
      editable('segment_2', 'Three four.', 4000, 8000),
    ];
    const secondBlank = {
      segmentId: 'segment_2',
      startOffset: 0,
      endOffset: 5,
      answer: 'Three',
      acceptedAnswers: [],
    };
    const merged = mergeTranscriptSegment(two, 'segment_1', 'next')!;
    const afterMerge = reconcileTranscriptBlanks(two, merged.segments, [secondBlank]);
    expect(afterMerge.blanks[0]).toMatchObject({
      segmentId: 'segment_1',
      startOffset: 9,
      endOffset: 14,
    });
    const unmerged = reconcileTranscriptBlanks(merged.segments, two, afterMerge.blanks);
    expect(unmerged.blanks).toEqual([secondBlank]);
    // Lineage remains attached after a merge, but subsequent text edits are not another merge.
    expect(
      reconcileTranscriptBlanks(
        merged.segments,
        [{ ...merged.segments[0]!, text: 'We sailed home.' }],
        afterMerge.blanks,
      ),
    ).toEqual({ blanks: [], droppedCount: 1 });
    expect(
      reconcileTranscriptBlanks(merged.segments, merged.segments, afterMerge.blanks).blanks,
    ).toEqual(afterMerge.blanks);
    // An existing split child must likewise not bypass answer-range reconciliation on edit.
    const editedSplit = split.segments.map((segment) =>
      segment.id === split.activeId ? { ...segment, text: 'New ending.' } : segment,
    );
    expect(reconcileTranscriptBlanks(split.segments, editedSplit, afterSplit.blanks)).toEqual({
      blanks: [],
      droppedCount: 1,
    });
    const edited = [{ ...two[1]!, text: 'Three bright four.' }];
    expect(reconcileTranscriptBlanks(two, edited, [secondBlank]).blanks[0]?.startOffset).toBe(0);
  });

  it('keeps long variable-height rows visible in a bounded virtual window', () => {
    const heights = Array.from({ length: 1000 }, (_, index) =>
      estimateReviewRowHeight(
        'Long sentence '.repeat(index % 17 ? 4 : 90),
        '长译文'.repeat(index % 7 ? 3 : 24),
        720,
      ),
    );
    const top = heights.slice(0, 940).reduce((sum, height) => sum + height, 0);
    const result = virtualWindow(heights, top, 560, 6);
    const visibleStart = heights.slice(0, result.start).reduce((sum, height) => sum + height, 0);
    const visibleEnd = heights.slice(0, result.end).reduce((sum, height) => sum + height, 0);
    expect(visibleStart).toBeLessThanOrEqual(top);
    expect(visibleEnd).toBeGreaterThanOrEqual(top + 560);
    expect(result.end - result.start).toBeLessThan(30);
    expect(result.bottom).toBe(heights.slice(result.end).reduce((sum, height) => sum + height, 0));
    expect(estimateReviewRowHeight('Long '.repeat(400), '中文'.repeat(200), 720)).toBeGreaterThan(
      84,
    );
    expect(splitOffsetAtTime('one two three four', 0, 8000, 4000)).not.toBeNull();
  });
});

it('repairs explicit cleared timing and ignores repeated unchanged edits', () => {
  const saved = editable('s1', 'We listen.', 0, 2000);
  const [cleared] = patchTranscriptSegment([saved], saved.id, {
    startMs: null,
    endMs: null,
    timingCleared: true,
  });
  expect(cleared?.timingCleared).toBe(true);
  const [repaired] = patchTranscriptSegment([cleared!], saved.id, { startMs: 0, endMs: 2000 });
  expect(repaired?.timingCleared).toBe(false);
  expect(patchTranscriptSegment([repaired!], saved.id, { startMs: 0 })[0]).toBe(repaired);
});
