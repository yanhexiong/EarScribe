import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatClock,
  formatMeasuredAmount,
  pushSample,
  sampleRate,
} from './progress-units';

describe('progress units', () => {
  it('formats bytes and clock readings', () => {
    expect(formatBytes(319_884_519)).toBe('305 MB');
    expect(formatBytes(1_621_667_421)).toBe('1.51 GB');
    expect(formatBytes(13_000_000)).toBe('12.4 MB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatClock(245_000)).toBe('4:05');
    expect(formatClock(3_723_000)).toBe('1:02:03');
  });

  it('formats only the units the client owns', () => {
    expect(
      formatMeasuredAmount({
        completedUnits: 319_884_519,
        totalUnits: 1_621_667_421,
        unit: 'bytes',
      }),
    ).toBe('305 MB / 1.51 GB');
    expect(formatMeasuredAmount({ completedUnits: 65, totalUnits: 245, unit: 'seconds' })).toBe(
      '1:05 / 4:05',
    );
    expect(formatMeasuredAmount({ completedUnits: 3, totalUnits: 9, unit: 'count' })).toBeNull();
    expect(formatMeasuredAmount({ completedUnits: 3, totalUnits: 9 })).toBeNull();
  });

  it('measures a rate over a sliding window and restarts when the amount goes back', () => {
    let samples = pushSample([], { atMs: 0, done: 0 });
    samples = pushSample(samples, { atMs: 1000, done: 10 * 1024 * 1024 });
    expect(sampleRate(samples)).toBeNull();
    samples = pushSample(samples, { atMs: 4000, done: 40 * 1024 * 1024 });
    expect(sampleRate(samples)).toBe(10 * 1024 * 1024);
    samples = pushSample(samples, { atMs: 30_000, done: 40 * 1024 * 1024 });
    expect(samples).toHaveLength(1);
    expect(pushSample(samples, { atMs: 31_000, done: 5 })).toEqual([{ atMs: 31_000, done: 5 }]);
  });
});
