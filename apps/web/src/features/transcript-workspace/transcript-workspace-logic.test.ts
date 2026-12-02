import { transcriptTaskResultText } from './transcript-workspace-logic';
import { expect, it } from 'vitest';
import { estimateOcrDuration, estimateSpeechDuration } from './transcript-workspace-logic.js';

it('estimates OCR work from observed per-frame CPU time and frame-difference skips', () => {
  const measured = {
    engine: 'local_bilingual' as const,
    secondsPerFrame: 0.4,
    skipRatio: 0.75,
    sampledFrames: 100,
    observedAt: '2026-10-30T00:00:00.000Z',
  };
  expect(estimateOcrDuration(60_000, measured, 4)).toBe(24_000);
  expect(estimateOcrDuration(null, measured)).toBeNull();
  expect(estimateOcrDuration(60_000, { ...measured, secondsPerFrame: Number.NaN })).toBeNull();
  expect(estimateOcrDuration(60_000, { secondsPerFrame: 0.4, skipRatio: Number.NaN })).toBeNull();
  expect(estimateOcrDuration(60_000, { secondsPerFrame: 0.4, skipRatio: 1.2 })).toBeNull();
});

it('does not invent a speech estimate when no measured speed is available', () => {
  expect(estimateSpeechDuration(600_000, null)).toBeNull();
  expect(estimateSpeechDuration(600_000, 0.5)).toBe(300_000);
});

it('reports actual OCR result counts instead of implying every sentence is confirmed', () => {
  expect(
    transcriptTaskResultText({
      outputSummary: {
        shape: 'object',
        byteLength: 100,
        fields: { segmentCount: 113, lowConfidenceCount: 9, translationCount: 110 },
      },
    }),
  ).toBe('识别已完成 · 生成 113 句 · 9 句识别把握较低 · 110 句带中文翻译，新文稿版本已加入校对。');
});
