import { expect, it } from 'vitest';
import { reviewTimelineCues, timelineFrameTimes } from './review-timeline-logic';
import type { EditableTranscriptSegment } from './review-workspace-types';

it('samples only the panned viewport and never requests the exclusive video end', () => {
  const times = timelineFrameTimes({ startMs: 60_000, endMs: 90_000 }, 90_000);
  expect(times).toHaveLength(6);
  expect(times[0]).toBe(60_000);
  expect(times.at(-1)).toBe(89_999);
  expect(times.every((time) => time >= 60_000 && time < 90_000)).toBe(true);
});
it('deduplicates tiny ranges and omits missing media', () => {
  expect(timelineFrameTimes({ startMs: 0, endMs: 1 }, 1)).toEqual([0]);
  expect(timelineFrameTimes({ startMs: 0, endMs: 100 }, null)).toEqual([]);
});

it('auditions edited boundaries instead of stale saved playback padding', () => {
  const segment: EditableTranscriptSegment = {
    id: 's',
    text: 'We listen.',
    startMs: 1000,
    endMs: 3000,
    excluded: false,
    source: {
      id: 's',
      revisionId: 'r',
      ordinal: 0,
      text: 'We listen.',
      textStartOffset: 0,
      textEndOffset: 10,
      timeStartMs: 1000,
      timeEndMs: 3000,
      playbackStartMs: 900,
      playbackEndMs: 3100,
      alignmentStatus: 'manual',
      excludedFromExercises: false,
      createdAt: '2026-10-31T00:00:00Z',
    },
  };
  expect(reviewTimelineCues([segment], new Map())[0]).toMatchObject({
    playbackStartMs: 900,
    playbackEndMs: 3100,
  });
  const edited = reviewTimelineCues([{ ...segment, startMs: 1500 }], new Map())[0]!;
  expect(edited.startMs).toBe(1500);
  expect(edited.playbackStartMs).toBeUndefined();
  expect(edited.playbackEndMs).toBeUndefined();
});
