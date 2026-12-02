import { describe, expect, it } from 'vitest';
import {
  derivedProgressIntervalMs,
  derivedWriterYieldMs,
  nextDerivedBatchSize,
  shouldReportDerivedProgress,
} from './derived-rebuild-scheduling.js';

describe('derived rebuild scheduling', () => {
  it('adapts batch size toward a 30 ms transaction target within bounded steps', () => {
    expect(nextDerivedBatchSize(25, 8)).toBe(32);
    expect(nextDerivedBatchSize(25, 60)).toBe(12);
    expect(nextDerivedBatchSize(1, 300)).toBe(1);
    expect(nextDerivedBatchSize(1, 8)).toBe(2);
    expect(nextDerivedBatchSize(50, 1)).toBe(50);
    expect(nextDerivedBatchSize(25, Number.NaN)).toBe(32);
  });

  it('yields in proportion to the preceding transaction duration with bounds', () => {
    expect(derivedWriterYieldMs(8)).toBe(5);
    expect(derivedWriterYieldMs(30)).toBe(5);
    expect(derivedWriterYieldMs(120)).toBe(12);
    expect(derivedWriterYieldMs(500)).toBe(20);
  });

  it('reports once per second and always reports the completed state', () => {
    expect(derivedProgressIntervalMs).toBe(1000);
    expect(shouldReportDerivedProgress(undefined, 10, false)).toBe(true);
    expect(shouldReportDerivedProgress(10, 1009, false)).toBe(false);
    expect(shouldReportDerivedProgress(10, 1010, false)).toBe(true);
    expect(shouldReportDerivedProgress(10, 11, true)).toBe(true);
  });
});
