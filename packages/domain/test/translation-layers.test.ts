import { createEmptyState } from '@listening/contracts';
import type {
  AppState,
  MaterialRevision,
  NewSegmentInput,
  Segment,
  StoredSegmentTranslation,
  TranslationImportCue,
} from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { carryTimedTranslations } from '../src/translation-carryover.js';
import { applyTranslationImport, mapTranslationCues } from '../src/translation-import.js';

const time = '2026-11-04T00:00:00.000Z';

function makeSegment(
  id: string,
  ordinal: number,
  text: string,
  start: number | null,
  end: number | null,
  revisionId = 'revision-next',
): Segment {
  return {
    id,
    revisionId,
    ordinal,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs: start,
    timeEndMs: end,
    alignmentStatus: 'needs_review',
    excludedFromExercises: false,
    createdAt: time,
  };
}

function makeRevision(id = 'revision-next'): MaterialRevision {
  return {
    id,
    materialId: 'material-1',
    revisionNumber: 2,
    parentRevisionId: 'revision-old',
    version: 3,
    rawText: null,
    transcriptText: null,
    correctedText: 'New text.',
    transcriptKind: 'transcription',
    status: 'needs_review',
    createdAt: time,
    publishedAt: null,
    archivedAt: null,
  };
}

function makeState(): AppState {
  return createEmptyState({ id: 'learner-1', timeZone: 'UTC', createdAt: time });
}

function translation(
  revisionId: string,
  segmentId: string,
  text: string,
  source: StoredSegmentTranslation['source'],
  origin: StoredSegmentTranslation['origin'],
  version = 1,
): StoredSegmentTranslation {
  return { revisionId, segmentId, text, source, origin, version, updatedAt: time };
}

describe('translation cue mapping', () => {
  it('uses the greatest time overlap, breaks ties by sentence order, and joins cues by time', () => {
    const later = makeSegment('later', 1, 'Later.', 1_000, 2_000);
    const earlier = makeSegment('earlier', 0, 'Earlier.', 0, 1_000);
    const cues: TranslationImportCue[] = [
      { text: '对。', timeStartMs: 100, timeEndMs: 200 },
      { text: '是。', timeStartMs: 0, timeEndMs: 2_000 },
      { text: 'English only', timeStartMs: 10, timeEndMs: 20 },
      { text: '无法匹配。', timeStartMs: null, timeEndMs: null },
    ];
    const result = mapTranslationCues([later, earlier], cues);
    expect(result.assignments).toEqual([{ segmentId: 'earlier', text: '是。对。' }]);
    expect(result.unmatchedCues).toEqual([
      { text: '无法匹配。', timeStartMs: null, timeEndMs: null },
    ]);
    expect(result.noCueSegmentIds).toEqual(['later']);
  });

  it('skips sentence segments without valid times', () => {
    const result = mapTranslationCues(
      [makeSegment('untimed', 0, 'No timing.', null, null)],
      [{ text: '中文。', timeStartMs: 0, timeEndMs: 500 }],
    );
    expect(result.assignments).toEqual([]);
    expect(result.noCueSegmentIds).toEqual([]);
    expect(result.unmatchedCues).toHaveLength(1);
  });
});

describe('translation import writes', () => {
  it('honors overwrite policies and protects concurrent edits without counting conflicts as kept', () => {
    const state = makeState();
    const segment = makeSegment('segment-1', 0, 'Hello.', 0, 1_000);
    state.segments.push(segment);
    state.translations = [
      translation('revision-next', 'segment-1', '手动。', 'user', { kind: 'user' }),
    ];
    const revision = makeRevision();
    const cues = [{ text: '字幕。', timeStartMs: 0, timeEndMs: 1_000 }];

    const emptyOnly = applyTranslationImport(
      state,
      revision,
      cues,
      'empty_only',
      { kind: 'subtitle_file', fileName: 'zh.srt' },
      { 'segment-1': 1 },
      time,
    );
    expect(emptyOnly).toMatchObject({ keptCount: 1, replacedCount: 0, conflictCount: 0 });
    expect(state.translations?.[0]?.text).toBe('手动。');

    const replaceHuman = applyTranslationImport(
      state,
      revision,
      cues,
      'replace_subtitle_and_model',
      { kind: 'subtitle_file', fileName: 'zh.srt' },
      { 'segment-1': 1 },
      time,
    );
    expect(replaceHuman.keptCount).toBe(1);

    const staleSnapshot = applyTranslationImport(
      state,
      revision,
      cues,
      'replace_all',
      { kind: 'subtitle_file', fileName: 'zh.srt' },
      { 'segment-1': null },
      time,
    );
    expect(staleSnapshot).toMatchObject({ conflictCount: 1, keptCount: 0, replacedCount: 0 });

    const replaceAll = applyTranslationImport(
      state,
      revision,
      cues,
      'replace_all',
      { kind: 'subtitle_file', fileName: 'zh.srt' },
      { 'segment-1': 1 },
      time,
    );
    expect(replaceAll.replacedCount).toBe(1);
    expect(state.translations?.[0]).toMatchObject({
      text: '字幕。',
      source: 'subtitle',
      origin: { kind: 'subtitle_file', fileName: 'zh.srt' },
      version: 2,
    });
    expect(segment.translationNeedsReview).toBe(true);
    expect(revision.version).toBe(3);
  });

  it('does not bump a translation version when a retried replacement writes the same content and origin', () => {
    const state = makeState();
    state.segments.push(makeSegment('segment-1', 0, 'Hello.', 0, 1_000));
    state.translations = [
      translation('revision-next', 'segment-1', '你好。', 'subtitle', {
        kind: 'subtitle_file',
        fileName: 'zh.srt',
      }) satisfies StoredSegmentTranslation,
    ];
    const result = applyTranslationImport(
      state,
      makeRevision(),
      [{ text: '你好。', timeStartMs: 0, timeEndMs: 1_000 }],
      'replace_all',
      { kind: 'subtitle_file', fileName: 'zh.srt' },
      { 'segment-1': 1 },
      time,
    );
    expect(result.replacedCount).toBe(0);
    expect(state.translations?.[0]?.version).toBe(1);
  });
});

describe('source revision translation carryover', () => {
  it('retains parent rows and joins timed user and subtitle sources with user provenance', () => {
    const state = makeState();
    const parent = [
      makeSegment('old-1', 0, 'First clause.', 0, 1_000, 'revision-old'),
      makeSegment('old-2', 1, 'Second clause.', 1_000, 2_000, 'revision-old'),
    ];
    state.segments.push(...parent);
    state.translations = [
      translation('revision-old', 'old-1', '手动译文', 'user', { kind: 'user' }),
      translation('revision-old', 'old-2', '字幕译文。', 'subtitle', {
        kind: 'caption_track',
        trackLanguage: 'zh-Hans',
      }),
    ];
    const previousRows = structuredClone(state.translations);
    const next = [makeSegment('new-1', 0, 'Combined sentence.', 0, 2_000)];
    const input: NewSegmentInput[] = [
      {
        text: 'Combined sentence.',
        textStartOffset: 0,
        textEndOffset: 18,
        timeStartMs: 0,
        timeEndMs: 2_000,
        translation: 'fresh subtitle',
        translationSource: 'subtitle',
        translationNeedsReview: true,
      },
    ];
    const summary = carryTimedTranslations(state, parent, next, input, time);
    expect(summary).toEqual({ carriedCount: 1, droppedCount: 0 });
    expect(state.translations?.slice(0, 2)).toEqual(previousRows);
    expect(state.translations?.[2]).toMatchObject({
      revisionId: 'revision-next',
      segmentId: 'new-1',
      text: '手动译文字幕译文。',
      source: 'user',
      origin: { kind: 'user' },
    });
    expect(next[0]?.translationNeedsReview).toBe(true);
  });

  it('carries model translations only for unchanged text and drops untimed translations', () => {
    const state = makeState();
    const parent = [
      makeSegment('model-same', 0, 'Keep exact.', 0, 1_000, 'revision-old'),
      makeSegment('model-changed', 1, 'Old text.', 1_000, 2_000, 'revision-old'),
      makeSegment('untimed', 2, 'No timing.', null, null, 'revision-old'),
    ];
    state.segments.push(...parent);
    state.translations = parent.map((segment) =>
      translation('revision-old', segment.id, `译文 ${segment.id}`, 'model', {
        kind: 'model',
        model: 'test-model',
      }),
    );
    const next = [
      makeSegment('new-same', 0, 'Keep exact.', 0, 1_000),
      makeSegment('new-changed', 1, 'Changed text.', 1_000, 2_000),
    ];
    const summary = carryTimedTranslations(state, parent, next, [], time);
    expect(summary).toEqual({ carriedCount: 1, droppedCount: 2 });
    expect(state.translations?.filter((item) => item.revisionId === 'revision-next')).toEqual([
      expect.objectContaining({ segmentId: 'new-same', text: '译文 model-same' }),
    ]);
  });

  it('can suppress carryover while preserving immutable parent translations', () => {
    const state = makeState();
    const parent = [makeSegment('old', 0, 'Old.', 0, 1_000, 'revision-old')];
    state.translations = [translation('revision-old', 'old', '旧译文。', 'user', { kind: 'user' })];
    const next = [makeSegment('new', 0, 'New.', 0, 1_000)];
    const summary = carryTimedTranslations(state, parent, next, [], time, false);
    expect(summary).toEqual({ carriedCount: 0, droppedCount: 1 });
    expect(state.translations).toHaveLength(1);
    expect(state.translations?.[0]?.revisionId).toBe('revision-old');
  });
});

it('preserves pending translation review even when source timing and text did not change', () => {
  const state = makeState();
  const parent = [
    { ...makeSegment('old', 0, 'Hello.', 0, 1000, 'revision-old'), translationNeedsReview: true },
  ];
  state.translations = [translation('revision-old', 'old', '你好。', 'subtitle', { kind: 'ocr' })];
  const next = [makeSegment('new', 0, 'Hello.', 0, 1000)];
  carryTimedTranslations(state, parent, next, [], time);
  expect(next[0]?.translationNeedsReview).toBe(true);
});

it('does not label legacy human content as a preceding subtitle file when cues join', () => {
  const state = makeState();
  const parent = [
    makeSegment('a', 0, 'A.', 0, 1000, 'revision-old'),
    makeSegment('b', 1, 'B.', 1000, 2000, 'revision-old'),
  ];
  state.translations = [
    translation('revision-old', 'a', '甲。', 'subtitle', {
      kind: 'subtitle_file',
      fileName: 'a.srt',
    }),
    translation('revision-old', 'b', '乙。', 'user', undefined),
  ];
  const next = [makeSegment('new', 0, 'A. B.', 0, 2000)];
  carryTimedTranslations(state, parent, next, [], time);
  expect(state.translations.find((row) => row.segmentId === 'new')).toMatchObject({
    text: '甲。乙。',
    source: 'user',
    origin: { kind: 'user' },
  });
});
