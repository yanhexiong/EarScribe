import { describe, expect, it } from 'vitest';
import {
  formatOcrEstimate,
  sameSubtitleRegion,
  sampleTimes,
  selectedOcrRange,
} from './ocr-logic.js';

describe('subtitle OCR estimates', () => {
  it('validates OCR ranges and keeps whole material as an unbounded range', () => {
    expect(selectedOcrRange(true, 'invalid', '', 10_000)).toEqual({
      startMs: null,
      endMs: null,
    });
    expect(selectedOcrRange(false, '1.2', '5', 10_000)).toEqual({
      startMs: 1200,
      endMs: 5000,
    });
    expect(selectedOcrRange(false, '5', '5', 10_000)).toBeNull();
    expect(selectedOcrRange(false, '1', '12', 10_000)).toBeNull();
  });
  it('compares normalized subtitle regions without object identity', () => {
    expect(
      sameSubtitleRegion(
        { top: 0.72, bottom: 1, left: 0, right: 1 },
        { top: 0.72, bottom: 1, left: 0, right: 1 },
      ),
    ).toBe(true);
    expect(
      sameSubtitleRegion(
        { top: 0.72, bottom: 1, left: 0, right: 1 },
        { top: 0.71, bottom: 1, left: 0, right: 1 },
      ),
    ).toBe(false);
  });
  it('uses measured per-frame speed and observed skipped-frame ratio', () => {
    expect(formatOcrEstimate(60)).toBe('本地 CPU 约 1 分钟');
    expect(formatOcrEstimate(30, '视觉 API')).toBe('视觉 API 约 30 秒');
  });

  it('waits for measured speed and rejects invalid estimates', () => {
    expect(formatOcrEstimate(null)).toBe('本地 CPU 整段速率待测（首次识别后校准）');
    expect(formatOcrEstimate(null, '视觉 API')).toBe('视觉 API 整段速率待测');
  });

  it('samples the selected range evenly, including both boundaries', () => {
    expect(sampleTimes(10, 1010, 6)).toEqual([10, 210, 410, 610, 810, 1010]);
    expect(sampleTimes(999, 999, 6)).toEqual([999]);
    expect(sampleTimes(500, 100)).toEqual([]);
  });
});
