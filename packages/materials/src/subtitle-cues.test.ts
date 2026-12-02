import { describe, it, expect } from 'vitest';
import { mergeSubtitleFrames, segmentSubtitleCues } from './subtitle-cues.js';
import type { SubtitleOcrPreviewFrame, MaterialProcessingOptions } from '@listening/contracts';
const frame = (
  atMs: number,
  text: string,
  translation = '',
  confidence: number | null = 0.95,
): SubtitleOcrPreviewFrame => ({
  atMs,
  cropUrl: null,
  lines: [
    ...(text ? [{ text, language: 'en' as const, confidence, kept: true }] : []),
    ...(translation
      ? [{ text: translation, language: 'zh' as const, confidence: 0.95, kept: false }]
      : []),
  ],
});
const options = { splitOnCommas: true, maxSentenceWords: 25 } as MaterialProcessingOptions;
describe('subtitle cue reconstruction', () => {
  it('merges tiny OCR differences but preserves blank gaps and short distinct words', () => {
    const cues = mergeSubtitleFrames(
      [
        frame(0, "We're gonna go", '我们要走'),
        frame(500, "We're gonna go!", '我们要走'),
        frame(1000, ''),
        frame(1500, "We're gonna go", '我们要走'),
        frame(2000, 'cat'),
        frame(2500, 'car'),
      ],
      500,
      3000,
    );
    expect(cues).toHaveLength(4);
    expect(cues[0]).toMatchObject({ startMs: 0, endMs: 1000 });
    expect(cues[1]!.startMs).toBe(1500);
    expect(cues.slice(2).map((c) => c.text)).toEqual(['cat', 'car']);
  });
  it('joins a sentence across cues and aligns Chinese translations in the same order', () => {
    const cues = mergeSubtitleFrames(
      [
        frame(0, 'We need', '我们需要'),
        frame(500, 'more storage.', '更多空间。'),
        frame(1000, "Let's go.", '走吧。', 0.4),
      ],
      500,
      1500,
    );
    const result = segmentSubtitleCues(cues, 'sentence', options);
    expect(result.map((c) => c.text)).toEqual(['We need more storage.', "Let's go."]);
    expect(result[0]).toMatchObject({ startMs: 0, endMs: 1000, translation: '我们需要更多空间。' });
    expect(result[1]?.confidence).toBe(0.4);
    expect(segmentSubtitleCues(cues, 'cue', options)).toHaveLength(3);
  });
  it('splits long sentences at configured commas and never overlaps the resulting timing', () => {
    const cues = mergeSubtitleFrames(
      [
        frame(
          0,
          'We need to think carefully, because prices keep increasing, and we have many files.',
          '我们应仔细考虑。',
        ),
      ],
      1000,
      1000,
    );
    const result = segmentSubtitleCues(cues, 'sentence', { ...options, maxSentenceWords: 5 });
    expect(result.length).toBeGreaterThan(1);
    for (let i = 1; i < result.length; i++)
      expect(result[i]!.startMs).toBeGreaterThanOrEqual(result[i - 1]!.endMs);
  });
});
