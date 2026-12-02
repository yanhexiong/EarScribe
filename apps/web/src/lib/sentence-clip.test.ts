import { describe, expect, it } from 'vitest';
import { sentenceClip } from './sentence-clip';

const source = {
  timeStartMs: 1000,
  timeEndMs: 2000,
  playbackStartMs: 920,
  playbackEndMs: 2120,
};

describe('sentenceClip', () => {
  it('uses the saved padded playback range for unchanged sentence times', () => {
    expect(sentenceClip({ startMs: 1000, endMs: 2000, source })).toEqual({
      startMs: 920,
      endMs: 2120,
    });
  });

  it('falls back to edited sentence times when saved padding is stale', () => {
    expect(sentenceClip({ startMs: 1100, endMs: 2000, source })).toEqual({
      startMs: 1100,
      endMs: 2000,
    });
  });

  it.each([
    [null, null],
    [1000, null],
    [null, 2000],
  ])('returns null when sentence times are incomplete (%s, %s)', (startMs, endMs) => {
    expect(sentenceClip({ startMs, endMs, source })).toBeNull();
  });
});
