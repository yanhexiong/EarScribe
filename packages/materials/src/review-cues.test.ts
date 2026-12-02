import { describe, it, expect } from 'vitest';
import { buildReviewCues, resolveReviewAlignment, resolveReviewWords } from './review-cues.js';
import type { AlignedWord, AudioTextAlignmentResult } from './types.js';
const text = 'We brought apples, and pears.';
const segment = { id: 's', text, textStartOffset: 100, timeStartMs: 1000, timeEndMs: 6000 };
const blank = {
  id: 'b',
  startOffset: text.indexOf('apples'),
  endOffset: text.indexOf('apples') + 6,
};
const words: AlignedWord[] = [...text.matchAll(/\w+/g)].map((match, index) => ({
  text: match[0],
  sourceStartOffset: 100 + match.index,
  sourceEndOffset: 100 + match.index + match[0].length,
  timeStartMs: 1000 + index * 1000,
  timeEndMs: 1800 + index * 1000,
  status: 'aligned',
  confidence: 1,
  evidence: [],
}));
describe('review clause playback evidence', () => {
  it('returns separate playback evidence for a whole-sentence review cue', () => {
    const result = buildReviewCues({
      segment: { ...segment, playbackStartMs: 920, playbackEndMs: 6120 },
      blank,
      words: [],
      segmentation: { splitOnCommas: false, maxSentenceWords: 100 },
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      timeStartMs: 1000,
      timeEndMs: 6000,
      playbackStartMs: 920,
      playbackEndMs: 6120,
    });
  });
  it('reuses ancestor word timing after a publication copy while rejecting changed text or ranges', () => {
    const original = {
      id: 'original',
      materialId: 'material',
      parentRevisionId: null,
      correctedText: ' '.repeat(100) + text,
    };
    const copy = { ...original, id: 'copy', parentRevisionId: 'original' };
    const timedSegment = {
      ...segment,
      ordinal: 0,
      textEndOffset: 100 + text.length,
      revisionId: 'copy',
    };
    const oldSegment = { ...timedSegment, revisionId: 'original' };
    const alignment: AudioTextAlignmentResult = {
      schemaVersion: 1,
      documentId: 'document',
      status: 'aligned',
      words,
      segments: [
        {
          segmentId: 'original-segment',
          sourceStartOffset: timedSegment.textStartOffset,
          sourceEndOffset: timedSegment.textEndOffset,
          timeStartMs: timedSegment.timeStartMs,
          timeEndMs: timedSegment.timeEndMs,
          status: 'aligned',
          confidence: null,
          evidence: [],
        },
      ],
      unmatchedText: [],
      unmatchedAudio: [],
      matchedWordCount: words.length,
      sourceWordCount: words.length,
      timedWordCount: words.length,
      confidence: null,
      confidenceBasis: 'none',
      method: 'acoustic_forced_alignment',
      provider: 'fixture',
      warnings: [],
    };
    const input = {
      segment: timedSegment,
      revisions: [original, copy],
      segments: [oldSegment, timedSegment],
      alignmentForRevision: (id: string) => (id === 'original' ? alignment : undefined),
    };
    expect(resolveReviewWords(input)).toEqual(words);
    const shiftedSegment = {
      ...timedSegment,
      textStartOffset: 99,
      textEndOffset: 99 + text.length,
    };
    expect(
      resolveReviewWords({
        ...input,
        segment: shiftedSegment,
        segments: [oldSegment, shiftedSegment],
        revisions: [original, { ...copy, correctedText: ' '.repeat(99) + text }],
      }),
    ).toEqual(
      words.map((word) => ({
        ...word,
        sourceStartOffset: word.sourceStartOffset - 1,
        sourceEndOffset: word.sourceEndOffset - 1,
      })),
    );
    expect(buildReviewCues({ segment, blank, words: resolveReviewWords(input) })[0]?.timing).toBe(
      'aligned',
    );
    expect(
      resolveReviewWords({
        ...input,
        revisions: [original, { ...copy, correctedText: text + ' More.' }],
      }),
    ).toEqual([]);
    expect(
      resolveReviewWords({
        ...input,
        segments: [{ ...oldSegment, timeEndMs: 7000 }, timedSegment],
      }),
    ).toEqual([]);
    expect(
      resolveReviewWords({ ...input, revisions: [{ ...original, materialId: 'another' }, copy] }),
    ).toEqual([]);
    expect(
      resolveReviewWords({
        ...input,
        alignmentForRevision: () => ({ ...alignment, segments: [] }),
      }),
    ).toEqual([]);
  });
  it('reports only the expired ancestor cue overlapping the requested sentence and never reuses its words', () => {
    const original = {
      id: 'original',
      materialId: 'material',
      parentRevisionId: null,
      correctedText: ' '.repeat(100) + text,
    };
    const copy = { ...original, id: 'copy', parentRevisionId: 'original' };
    const timedSegment = {
      ...segment,
      ordinal: 0,
      textEndOffset: 100 + text.length,
      revisionId: 'copy',
    };
    const oldSegment = { ...timedSegment, revisionId: 'original' };
    const alignment: AudioTextAlignmentResult = {
      schemaVersion: 1,
      documentId: 'document',
      status: 'aligned',
      words,
      segments: [
        {
          segmentId: 'old-segment',
          sourceStartOffset: timedSegment.textStartOffset,
          sourceEndOffset: timedSegment.textEndOffset,
          timeStartMs: timedSegment.timeStartMs,
          timeEndMs: timedSegment.timeEndMs,
          status: 'aligned',
          confidence: 1,
          evidence: ['fixture'],
        },
      ],
      unmatchedText: [],
      unmatchedAudio: [],
      matchedWordCount: words.length,
      sourceWordCount: words.length,
      timedWordCount: words.length,
      confidence: 1,
      confidenceBasis: 'none',
      method: 'acoustic_forced_alignment',
      provider: 'fixture',
      warnings: [],
    };
    const input = {
      segment: timedSegment,
      revisions: [original, copy],
      segments: [oldSegment, timedSegment],
      alignmentForRevision: (id: string) => (id === 'original' ? alignment : undefined),
    };
    const expired = {
      ...alignment.segments[0]!,
      reason: 'source_evidence_missing' as const,
      ordinal: 0,
    };

    expect(
      resolveReviewAlignment({
        ...input,
        alignmentForRevision: (id: string) =>
          id === 'original' ? { ...alignment, segments: [], expiredCues: [expired] } : undefined,
      }),
    ).toEqual({ words: [], expired: true });
    expect(
      resolveReviewAlignment({
        ...input,
        alignmentForRevision: (id: string) =>
          id === 'original'
            ? {
                ...alignment,
                expiredUnmatchedText: [
                  {
                    text: 'old text',
                    startOffset: timedSegment.textStartOffset,
                    endOffset: timedSegment.textEndOffset,
                    segmentId: 'legacy-reference',
                    reason: 'source_evidence_missing',
                  },
                ],
              }
            : undefined,
      }),
    ).toEqual({ words: [], expired: true });
    expect(
      resolveReviewAlignment({
        ...input,
        alignmentForRevision: (id: string) =>
          id === 'original'
            ? {
                ...alignment,
                expiredCues: [
                  {
                    ...expired,
                    sourceStartOffset: 900,
                    sourceEndOffset: 910,
                    ordinal: 2,
                  },
                ],
              }
            : undefined,
      }),
    ).toMatchObject({ words, expired: false });
  });
  it('splits on comma and maps real global word offsets while concealing the answer', () => {
    const cues = buildReviewCues({
      segment,
      blank,
      words,
      segmentation: { maxSentenceWords: 1 },
    });
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({
      clozeText: 'We brought {{blank:b}},',
      hiddenWordCount: 1,
      timeStartMs: 1000,
      timeEndMs: 3800,
      timing: 'aligned',
    });
    expect(cues[1]).toMatchObject({ clozeText: 'and pears.', timeStartMs: 4000, timeEndMs: 5800 });
    expect(JSON.stringify(cues)).not.toContain('apples');
    expect(cues[0]).not.toHaveProperty('sourceStartOffset');
  });
  it('does not invent equal lengths from only a paragraph timestamp', () => {
    const shortComma = buildReviewCues({ segment, blank });
    expect(shortComma).toHaveLength(1);
    expect(shortComma[0]).toMatchObject({ timeStartMs: 1000, timeEndMs: 6000, timing: 'segment' });
    const fullSentences = buildReviewCues({
      segment: { ...segment, text: 'We brought apples. And pears.' },
      blank,
    });
    expect(fullSentences).toHaveLength(2);
    expect(
      fullSentences.every((cue) => cue.timeStartMs === null && cue.timing === 'unavailable'),
    ).toBe(true);
    expect(
      buildReviewCues({ segment: { ...segment, text: 'We brought apples.' }, blank })[0],
    ).toMatchObject({ timeStartMs: 1000, timeEndMs: 6000, timing: 'segment' });
  });
  it('rejects stale or incomplete boundary alignment after editing text', () => {
    const cues = buildReviewCues({
      segment: { ...segment, text: text.replace('apples', 'oranges') },
      blank: { ...blank, endOffset: blank.endOffset + 1 },
      words,
      segmentation: { maxSentenceWords: 1 },
    });
    expect(cues.every((cue) => cue.timing === 'unavailable')).toBe(true);
    const partial = buildReviewCues({
      segment,
      blank,
      words: words.slice(1),
      segmentation: { maxSentenceWords: 1 },
    });
    expect(partial[0]?.timing).toBe('unavailable');
    expect(partial[1]?.timing).toBe('aligned');
  });
  it('masks each part of a phrase crossing a comma without exposing target characters', () => {
    const cues = buildReviewCues({
      segment,
      blank: { id: 'b', startOffset: blank.startOffset, endOffset: text.indexOf('pears') + 5 },
      words,
      segmentation: { maxSentenceWords: 1 },
    });
    expect(cues.map((cue) => cue.hiddenWordCount)).toEqual([1, 2]);
    expect(JSON.stringify(cues)).not.toMatch(/apples|pears/);
  });
  it('keeps short comma sentences whole and protects numeric separators when long splitting is enabled', () => {
    const short = buildReviewCues({
      segment: { ...segment, text: 'There are 1,000 birds, singing.' },
      blank: { id: 'b', startOffset: 500, endOffset: 505 },
    });
    expect(short).toHaveLength(1);
    expect(short[0]?.clozeText).toContain('1,000');

    const longText =
      'There are 1,000 birds singing quickly, while 5,000 fish swim slowly across the ocean.';
    const long = buildReviewCues({
      segment: { ...segment, text: longText },
      blank: { id: 'b', startOffset: 500, endOffset: 505 },
      segmentation: { maxSentenceWords: 4 },
    });
    expect(long.length).toBeGreaterThan(1);
    expect(long[0]?.clozeText).toContain('1,000');
    expect(long.map((cue) => cue.clozeText).join(' ')).toContain('5,000');
  });
});
