import { expect, it } from 'vitest';
import type { SubtitleOcrPreviewLine } from '@listening/contracts';
import {
  reviewChineseSubtitleLines,
  isSubtitleTranslationLine,
} from './chinese-subtitle-review.js';
const line = (
  text: string,
  language: 'zh' | 'en',
  left: number,
  top: number,
  right: number,
  bottom: number,
): SubtitleOcrPreviewLine => ({
  text,
  language,
  confidence: 0.99,
  kept: language === 'en',
  bounds: { left, top, right, bottom },
});
it('excludes a small side label only with a Chinese-English subtitle pair as evidence', () => {
  const input = [
    line('Crouch回', 'zh', 886, 0, 945, 18),
    line('完整中文字幕', 'zh', 136, 30, 825, 64),
    line('Cyberpunk for instance manages around fifty FPS.', 'en', 147, 66, 810, 93),
  ];
  const out = reviewChineseSubtitleLines(input);
  expect(out[0]?.translationEvidence).toMatchObject({
    useAsTranslation: false,
    reasons: ['small_unpaired_background'],
  });
  expect(out.filter(isSubtitleTranslationLine).map((l) => l.text)).toEqual(['完整中文字幕']);
  expect(input[0]?.translationEvidence).toBeUndefined();
  expect(reviewChineseSubtitleLines([input[0]!])[0]?.translationEvidence?.useAsTranslation).toBe(
    true,
  );
});
it('retains true Chinese fragments and mixed lines, exposing mixed-prefix evidence for review', () => {
  const mixed = line('6.EasilychangeCPU让配置过程不再那么吓人', 'zh', 180, 31, 642, 62);
  expect(reviewChineseSubtitleLines([mixed])[0]?.translationEvidence).toEqual({
    useAsTranslation: true,
    needsReview: true,
    reasons: ['mixed_script_prefix'],
  });
  const input = [
    line('举个例子', 'zh', 135, 30, 263, 63),
    line('完整字幕的另一部分', 'zh', 245, 30, 824, 64),
    line('Example subtitle with a second fragment', 'en', 147, 66, 810, 93),
  ];
  expect(reviewChineseSubtitleLines(input).filter(isSubtitleTranslationLine)).toHaveLength(2);
  expect(
    reviewChineseSubtitleLines([line('56K的平均速度', 'zh', 0, 0, 200, 30)])[0]?.translationEvidence
      ?.needsReview,
  ).toBe(false);
});
it('retains translation-only and geometry-free lines for manual checking', () => {
  const original: SubtitleOcrPreviewLine = {
    text: '原始中文',
    language: 'zh',
    confidence: null,
    kept: false,
  };
  expect(reviewChineseSubtitleLines([original]).filter(isSubtitleTranslationLine)).toHaveLength(1);
});
it('excludes background from both frame mergers while keeping the raw evidence visible', async () => {
  const { mergeSubtitleFrames } = await import('./subtitle-cues.js');
  const { mergeLocalSubtitleFrames } = await import('./subtitle-cleanup.js');
  const lines = reviewChineseSubtitleLines([
    line('Crouch回', 'zh', 886, 0, 945, 18),
    line('完整中文字幕', 'zh', 136, 30, 825, 64),
    line('Cyberpunk for instance manages around fifty FPS.', 'en', 147, 66, 810, 93),
  ]);
  const frames = [{ atMs: 0, cropUrl: null, lines }];
  expect(mergeSubtitleFrames(frames, 250, 250)[0]?.translation).toBe('完整中文字幕');
  expect(mergeLocalSubtitleFrames(frames, 250, 250).cues[0]?.translation).toBe('完整中文字幕');
  expect(frames[0]?.lines[0]?.text).toBe('Crouch回');
});
it('keeps a low-confidence occluded caption row and flags both of its fragments', () => {
  const a = line('56K的平均速度好', 'zh', 166, 21, 401, 66);
  const b = { ...line('753K6下行48Kb上行', 'zh', 519, 21, 794, 62), confidence: 0.81 };
  const out = reviewChineseSubtitleLines([a, b]);
  expect(out.filter(isSubtitleTranslationLine)).toHaveLength(2);
  expect(out.every((l) => l.translationEvidence?.needsReview)).toBe(true);
  expect(out[0]?.translationEvidence?.reasons).toContain('low_confidence_caption_row');
});
