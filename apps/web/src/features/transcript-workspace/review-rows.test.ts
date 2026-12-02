import { describe, expect, it } from 'vitest';
import type { Segment } from '@listening/contracts';
import type { SegmentTranslation } from '../../api/proposed';
import { resolveSegmentStarts } from '../../lib/segment-timing';
import type { EditableTranscriptSegment } from './review-workspace-types';
import { countReviewSentences, filterReviewSentences } from './review-logic';
import { buildReviewSentences } from './review-rows';

function makeSegment(overrides: Partial<Segment> = {}): Segment {
  return {
    id: 'segment-1',
    revisionId: 'revision-1',
    ordinal: 0,
    text: 'The source sentence.',
    textStartOffset: 0,
    textEndOffset: 20,
    timeStartMs: 0,
    timeEndMs: 2000,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: '2026-10-31T00:00:00.000Z',
    ...overrides,
  };
}

function buildRows(
  text: string,
  translationSource: 'subtitle' | 'model' | 'user' | null,
  subtitleEvidence = false,
  sourceOverrides: Partial<Segment> = {},
) {
  const source = makeSegment({ textEndOffset: text.length, ...sourceOverrides });
  const segment: EditableTranscriptSegment = {
    id: source.id,
    text,
    startMs: source.timeStartMs,
    endMs: source.timeEndMs,
    excluded: false,
    source,
  };
  const translations = new Map<string, SegmentTranslation>();
  if (translationSource)
    translations.set(source.id, {
      segmentId: source.id,
      text: '原句翻译。',
      source: translationSource,
      version: 1,
      updatedAt: '2026-10-31T00:00:00.000Z',
    });
  const resolved = resolveSegmentStarts([segment], { hasAudio: true, durationMs: 2000 });
  return buildReviewSentences(
    [segment],
    translations,
    'provided',
    new Map(resolved.map((entry) => [entry.id, entry])),
    2000,
    subtitleEvidence,
  );
}

describe('review sentence source labels', () => {
  it('uses subtitle translation or OCR task evidence when OCR provenance is absent on the segment', () => {
    expect(buildRows('The source sentence.', 'subtitle')[0]?.sourceLabel).toBe('字幕');
    expect(buildRows('The source sentence.', null, true)[0]?.sourceLabel).toBe('字幕');
  });

  it('does not take a separately imported subtitle translation as the source origin', () => {
    const [sentence] = buildReviewSentences(
      [
        {
          id: 's1',
          text: 'The source sentence.',
          startMs: 0,
          endMs: 1000,
          excluded: false,
          source: {
            id: 's1',
            revisionId: 'r1',
            ordinal: 0,
            text: 'The source sentence.',
            textStartOffset: 0,
            textEndOffset: 20,
            timeStartMs: 0,
            timeEndMs: 1000,
            alignmentStatus: 'aligned',
            excludedFromExercises: false,
            createdAt: '2026-11-04T00:00:00.000Z',
          },
        },
      ],
      new Map([
        [
          's1',
          {
            segmentId: 's1',
            text: '源句。',
            source: 'subtitle' as const,
            origin: { kind: 'subtitle_file' as const, fileName: 'a.zh.srt' },
            version: 1,
            updatedAt: '2026-11-04T00:00:00.000Z',
          },
        ],
      ]),
      'transcription',
      new Map(),
      8000,
    );
    expect(sentence?.sourceLabel).toBe('转写');
    expect(sentence?.translationOrigin).toBe('字幕文件');
  });

  it('marks edited text as manual even when its original source was subtitles', () => {
    expect(buildRows('The corrected sentence.', 'subtitle')[0]?.sourceLabel).toBe('手改');
  });

  it('does not label imported text as subtitles without subtitle evidence', () => {
    expect(buildRows('The source sentence.', 'user')[0]?.sourceLabel).toBe('导入');
  });
});

describe('listening advice review state', () => {
  const advice = {
    engine: 'wav2vec2-base-960h-onnx-int8-v2',
    confidence: 0.0001,
    needsListeningReview: true,
    reasons: ['speech_onset_precedes_ctc'],
  };

  it('moves manually confirmed advice out of the low-confidence queue without dropping provenance', () => {
    const [sentence] = buildRows('The source sentence.', null, false, {
      alignmentStatus: 'manual',
      alignmentReview: advice,
    });

    expect(sentence?.reviewState).toBe('confirmed');
    expect(sentence?.reviewMessage).toBe('语音起音可能早于句首');
    expect(sentence?.source.alignmentReview).toEqual(advice);
    expect(countReviewSentences([sentence!])).toEqual({
      all: 1,
      pending: 0,
      lowConfidence: 0,
      problems: 0,
      confirmed: 1,
    });
    expect(filterReviewSentences([sentence!], 'low-confidence', '')).toEqual([]);
    expect(filterReviewSentences([sentence!], 'confirmed', '')).toEqual([sentence]);
  });

  it('keeps unconfirmed automatic advice in the low-confidence queue', () => {
    const [sentence] = buildRows('The source sentence.', null, false, {
      alignmentStatus: 'aligned',
      alignmentReview: advice,
    });

    expect(sentence?.reviewState).toBe('low-confidence');
    expect(countReviewSentences([sentence!])).toMatchObject({ pending: 1, lowConfidence: 1 });
    expect(filterReviewSentences([sentence!], 'low-confidence', '')).toEqual([sentence]);
  });
});

it('exposes missing translations through the problems filter', () => {
  const source = makeSegment();
  const segment: EditableTranscriptSegment = {
    id: source.id,
    text: source.text,
    startMs: source.timeStartMs,
    endMs: source.timeEndMs,
    excluded: false,
    source,
    translationNeedsReview: true,
  };
  const resolved = resolveSegmentStarts([segment], { hasAudio: true, durationMs: 2000 });
  const [row] = buildReviewSentences(
    [segment],
    new Map(),
    'provided',
    new Map(resolved.map((entry) => [entry.id, entry])),
    2000,
  );

  expect(row?.reviewMessage).toBe('译文待补');
  expect(filterReviewSentences([row!], 'problems', '')).toEqual([row]);
});

it('keeps changed-source translations by identity and marks them for review', () => {
  const source = makeSegment({ text: 'The corrected source.', textEndOffset: 21 });
  source.translationNeedsReview = true;
  const segment: EditableTranscriptSegment = {
    id: source.id,
    text: source.text,
    startMs: source.timeStartMs,
    endMs: source.timeEndMs,
    excluded: false,
    source,
  };
  const translation: SegmentTranslation = {
    segmentId: source.id,
    text: '原句翻译。',
    source: 'user',
    version: 1,
    updatedAt: '2026-10-31T00:00:00.000Z',
  };
  const resolved = resolveSegmentStarts([segment], { hasAudio: true, durationMs: 2000 });
  const [row] = buildReviewSentences(
    [segment],
    new Map([[source.id, translation]]),
    'provided',
    new Map(resolved.map((entry) => [entry.id, entry])),
    2000,
  );

  expect(row?.translation).toBe(translation.text);
  expect(row?.translationNeedsReview).toBe(true);
  expect(row?.reviewMessage).toBe('译文待复核');
  expect(row?.reviewState).toBe('problem');
  expect(filterReviewSentences([row!], 'problems', '')).toEqual([row]);
});

it('does not classify intentionally untranslated English sentences as problems', () => {
  const rows = buildRows('The source sentence.', null);
  expect(rows[0]?.translationNeedsReview).toBe(false);
  expect(filterReviewSentences(rows, 'problems', '')).toEqual([]);
});
