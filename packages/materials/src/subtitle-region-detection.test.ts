import { expect, it } from 'vitest';
import { detectSubtitleBand, type SubtitleBandFrame } from './subtitle-region-detection.js';

it('finds repeated bilingual rows while ignoring a small logo and transient background text', () => {
  const frames: SubtitleBandFrame[] = Array.from({ length: 12 }, (_, index) => ({
    width: 1000,
    height: 600,
    lines: [
      { text: 'LTT', confidence: 1, bounds: { left: 10, right: 80, top: 15, bottom: 35 } },
      {
        text: 'Some different caption ' + index,
        confidence: 0.9,
        bounds: { left: 180, right: 820, top: 480, bottom: 505 },
      },
      {
        text: '这一帧的中文字幕',
        confidence: 0.9,
        bounds: { left: 230, right: 770, top: 520, bottom: 545 },
      },
      ...(index === 0
        ? [
            {
              text: 'A temporary full screen title',
              confidence: 1,
              bounds: { left: 100, right: 900, top: 240, bottom: 300 },
            },
          ]
        : []),
    ],
  }));
  const result = detectSubtitleBand(frames);
  expect(result.region?.top).toBeCloseTo(0.775);
  expect(result.region?.bottom).toBeGreaterThan(0.91);
  expect(result.framesWithText).toBe(12);
  expect(result.confidence).toBe(1);
});

it('supports top subtitles and returns no invented region for empty samples', () => {
  const result = detectSubtitleBand(
    Array.from({ length: 10 }, () => ({
      width: 1000,
      height: 600,
      lines: [
        {
          text: 'Caption at the top',
          confidence: 0.9,
          bounds: { left: 100, right: 900, top: 40, bottom: 65 },
        },
      ],
    })),
  );
  expect(result.region?.bottom).toBeLessThan(0.2);
  expect(
    detectSubtitleBand(Array.from({ length: 12 }, () => ({ width: 1000, height: 600, lines: [] })))
      .region,
  ).toBeNull();
});
