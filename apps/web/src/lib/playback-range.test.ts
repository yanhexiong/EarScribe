import { describe, expect, it } from 'vitest';
import {
  carriedPlaybackRange,
  playbackRange,
  unitPlaybackRange,
  withValidPlayback,
} from './playback-range';

const segment = { timeStartMs: 1000, timeEndMs: 2000, playbackStartMs: 920, playbackEndMs: 2120 };

describe('playbackRange', () => {
  it('prefers the saved playback range and falls back to the editor range', () => {
    expect(playbackRange(segment)).toEqual({ startMs: 920, endMs: 2120 });
    expect(playbackRange({ timeStartMs: 1000, timeEndMs: 2000 })).toEqual({
      startMs: 1000,
      endMs: 2000,
    });
    expect(playbackRange({ ...segment, playbackEndMs: null })).toEqual({
      startMs: 1000,
      endMs: 2000,
    });
    expect(playbackRange({ timeStartMs: null, timeEndMs: 2000 })).toBeNull();
  });

  it('spans a unit from the first audible start to the last end, skipping untimed sentences', () => {
    expect(
      unitPlaybackRange([
        { timeStartMs: null, timeEndMs: null },
        segment,
        { timeStartMs: 2100, timeEndMs: 3000, playbackStartMs: 2020, playbackEndMs: 3120 },
      ]),
    ).toEqual({ startMs: 920, endMs: 3120 });
    expect(unitPlaybackRange([{ timeStartMs: null, timeEndMs: null }])).toBeNull();
  });
});

describe('carriedPlaybackRange', () => {
  it('keeps the playback range only while both editor boundaries are unchanged', () => {
    expect(carriedPlaybackRange(segment, 1000, 2000)).toEqual({
      playbackStartMs: 920,
      playbackEndMs: 2120,
    });
    expect(carriedPlaybackRange(segment, 1100, 2000)).toEqual({});
    expect(carriedPlaybackRange(segment, 1000, 1900)).toEqual({});
    expect(carriedPlaybackRange(segment, null, null)).toEqual({});
    expect(carriedPlaybackRange({ timeStartMs: 1000, timeEndMs: 2000 }, 1000, 2000)).toEqual({});
  });
});

describe('withValidPlayback', () => {
  it('keeps valid ranges and drops ones the server would reject', () => {
    const next = { timeStartMs: 2100, timeEndMs: 3000, playbackStartMs: 2020, playbackEndMs: 3120 };
    expect(withValidPlayback([segment, next], 5000)).toEqual([segment, next]);
    // The learner moved the next start into this sentence's tail: the overlap exceeds 250 ms.
    const moved = { timeStartMs: 1800, timeEndMs: 3000 };
    expect(withValidPlayback([segment, moved], 5000)).toEqual([
      { timeStartMs: 1000, timeEndMs: 2000 },
      moved,
    ]);
    expect(withValidPlayback([segment], 2100)).toEqual([{ timeStartMs: 1000, timeEndMs: 2000 }]);
    expect(withValidPlayback([{ ...segment, timeStartMs: 900 }], 5000)).toEqual([
      { timeStartMs: 900, timeEndMs: 2000 },
    ]);
  });
});
