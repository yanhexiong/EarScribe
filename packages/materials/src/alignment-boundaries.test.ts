import { expect, it } from 'vitest';
import { deriveSegmentTimings, protectAlignmentBoundaries } from './alignment-boundaries.js';
import { alignAudioText } from './alignment.js';
import { createDefaultTextParser } from './text-parser.js';

it('does not limit padding in free silence merely because adjacent sharing is capped', () => {
  expect(
    deriveSegmentTimings([{ startMs: 600, endMs: 1200 }], 2000, { startMs: 500, endMs: 500 })[0],
  ).toMatchObject({ playbackStartMs: 100, playbackEndMs: 1700 });
});

it('keeps touching editor boundaries while allowing 200ms shared playback', () => {
  const result = deriveSegmentTimings(
    [
      { startMs: 20, endMs: 1000 },
      { startMs: 1000, endMs: 1900 },
    ],
    2000,
    { startMs: 80, endMs: 120 },
  );
  expect(result).toEqual([
    {
      timeStartMs: 20,
      timeEndMs: 1000,
      playbackStartMs: 0,
      playbackEndMs: 1120,
      needsReview: false,
    },
    {
      timeStartMs: 1000,
      timeEndMs: 1900,
      playbackStartMs: 920,
      playbackEndMs: 2000,
      needsReview: false,
    },
  ]);
});

it('caps shared playback at 250ms without clipping valid acoustic cores', () => {
  const ranges = [
    { startMs: 100, endMs: 1100 },
    { startMs: 1000, endMs: 2000 },
  ];
  const result = deriveSegmentTimings(ranges, 2300, { startMs: 500, endMs: 500 });
  expect(result[0]!.timeEndMs).toBe(result[1]!.timeStartMs);
  expect(result[0]!.playbackEndMs! - result[1]!.playbackStartMs!).toBe(250);
  result.forEach((r, i) => {
    expect(r.playbackStartMs!).toBeLessThanOrEqual(ranges[i]!.startMs);
    expect(r.playbackEndMs!).toBeGreaterThanOrEqual(ranges[i]!.endMs);
  });
});

it('maps fractional acoustic boundaries to integer persisted timestamps without shaving word edges', () => {
  const ranges = [
    { startMs: 100.7, endMs: 1100.4 },
    { startMs: 1000.2, endMs: 2000.6 },
  ];
  const result = deriveSegmentTimings(ranges, 2500, { startMs: 500, endMs: 500 });
  expect(
    result.every((r) => Number.isInteger(r.playbackStartMs) && Number.isInteger(r.playbackEndMs)),
  ).toBe(true);
  expect(result[0]!.playbackEndMs! - result[1]!.playbackStartMs!).toBeLessThanOrEqual(250);
  expect(result[0]!.playbackEndMs!).toBeGreaterThanOrEqual(ranges[0]!.endMs);
  expect(result[1]!.playbackStartMs!).toBeLessThanOrEqual(ranges[1]!.startMs);
});

it('requires review of intrinsically conflicting cores instead of presenting a clipped playback as accurate', () => {
  const result = deriveSegmentTimings(
    [
      { startMs: 100, endMs: 1600 },
      { startMs: 1000, endMs: 2000 },
    ],
    2200,
    { startMs: 80, endMs: 120 },
  );
  expect(
    result.every((r) => r.needsReview && r.playbackStartMs === null && r.playbackEndMs === null),
  ).toBe(true);
  expect(result[0]!.timeEndMs).toBeLessThanOrEqual(result[1]!.timeStartMs);
});
it('uses silent gaps without clipping core words or overlapping adjacent sentences', () => {
  const source = [
    { startMs: 30, endMs: 1000 },
    { startMs: 1101, endMs: 1900 },
    { startMs: 1900, endMs: 3000 },
  ];
  const result = protectAlignmentBoundaries(source, 3000, { startMs: 80, endMs: 120 });
  expect(result).toEqual([
    { startMs: 0, endMs: 1050, overlap: false },
    { startMs: 1051, endMs: 1900, overlap: false },
    { startMs: 1900, endMs: 3000, overlap: false },
  ]);
  result.forEach((r, i) => {
    expect(r.startMs).toBeLessThanOrEqual(source[i]!.startMs);
    expect(r.endMs).toBeGreaterThanOrEqual(source[i]!.endMs);
  });
});
it('preserves and flags already-overlapping evidence instead of hiding it with a cut', () => {
  expect(
    protectAlignmentBoundaries(
      [
        { startMs: 100, endMs: 1200 },
        { startMs: 1000, endMs: 1500 },
      ],
      2000,
      { startMs: 80, endMs: 120 },
    ),
  ).toEqual([
    { startMs: 100, endMs: 1200, overlap: true },
    { startMs: 1000, endMs: 1500, overlap: true },
  ]);
});
it('permits zero padding for baseline comparison and rejects invalid boundaries', () => {
  expect(
    protectAlignmentBoundaries([{ startMs: 100, endMs: 200 }], 1000, { startMs: 0, endMs: 0 })[0],
  ).toMatchObject({ startMs: 100, endMs: 200 });
  expect(() =>
    protectAlignmentBoundaries([{ startMs: 200, endMs: 100 }], 1000, { startMs: 80, endMs: 120 }),
  ).toThrow();
});

it('rejects the observed several-second DTW drift while allowing subsecond acoustic corrections', async () => {
  const { acousticRangeFitsSubtitle } = await import('./alignment-boundaries.js');
  expect(
    acousticRangeFitsSubtitle({ startMs: 83244, endMs: 84920 }, { startMs: 75442, endMs: 76610 }),
  ).toBe(false);
  expect(acousticRangeFitsSubtitle({ startMs: 67, endMs: 2677 }, { startMs: 0, endMs: 2166 })).toBe(
    true,
  );
});

it('maps timed transcript words to source offsets, applies clip offsets, and reports skipped invalid words', async () => {
  const document = await createDefaultTextParser().parse({
    format: 'text',
    content: 'We see a cat.',
  });
  const result = alignAudioText({
    document,
    audio: { durationMs: 5_000, originalOffsetMs: 1_000 },
    timedTranscript: {
      provider: 'fixture-asr',
      words: [
        { word: 'We', startMs: 100, endMs: 250, confidence: 0.9 },
        { word: 'see', startMs: 300, endMs: 550, confidence: 0.8 },
        { word: 'a', startMs: -1, endMs: 25, confidence: 0.7 },
        { word: 'a', startMs: 600, endMs: 675, confidence: 0.95 },
        { word: 'cat', startMs: 700, endMs: 1_000, confidence: 0.85 },
      ],
    },
  });

  expect(result.words.map((word) => word.text)).toEqual(['We', 'see', 'a', 'cat']);
  expect(result.words.map((word) => [word.timeStartMs, word.timeEndMs])).toEqual([
    [1_100, 1_250],
    [1_300, 1_550],
    [1_600, 1_675],
    [1_700, 2_000],
  ]);
  expect(result.words.map((word) => word.sourceStartOffset)).toEqual([
    document.text.indexOf('We'),
    document.text.indexOf('see'),
    document.text.indexOf('a'),
    document.text.indexOf('cat'),
  ]);
  expect(result).toMatchObject({
    status: 'aligned',
    method: 'timed_transcript_sequence',
    provider: 'fixture-asr',
    matchedWordCount: 4,
    sourceWordCount: 4,
    timedWordCount: 4,
    unmatchedAudio: [],
  });
  expect(result.warnings.map((warning) => warning.code)).toContain('invalid_timed_words');
});
