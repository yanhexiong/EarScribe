import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { ocrFramesToCues } from './translation-import-ocr.js';

function frame(atMs: number, lines: Array<{ text: string; language: 'en' | 'zh'; kept: boolean }>) {
  return {
    atMs,
    cropUrl: null,
    lines: lines.map((line) => ({ confidence: 0.9, ...line })),
  } satisfies SubtitleOcrPreviewFrame;
}

describe('translation OCR cue extraction', () => {
  it('keeps only Chinese lines and preserves their later time when they trail English', () => {
    const result = ocrFramesToCues(
      [
        frame(1000, [{ text: 'That is it.', language: 'en', kept: true }]),
        frame(1300, [
          { text: 'That is it.', language: 'en', kept: true },
          { text: '对。', language: 'zh', kept: false },
        ]),
        frame(1800, [{ text: '对。', language: 'zh', kept: false }]),
      ],
      500,
      3000,
    );

    expect(result).toEqual([{ text: '对。', timeStartMs: 1300, timeEndMs: 2300 }]);
  });

  it('splits inline English from a mixed recognition line before creating a cue', () => {
    const result = ocrFramesToCues(
      [frame(500, [{ text: 'It works. 对，就是这样。', language: 'zh', kept: true }])],
      500,
      3000,
    );
    expect(result[0]?.text).toBe('对，就是这样。');
  });

  it('does not bridge a frame where the Chinese subtitle is absent', () => {
    const result = ocrFramesToCues(
      [
        frame(0, [{ text: '对。', language: 'zh', kept: true }]),
        frame(500, []),
        frame(1000, [{ text: '对。', language: 'zh', kept: true }]),
      ],
      500,
      2000,
    );

    expect(result).toEqual([
      { text: '对。', timeStartMs: 0, timeEndMs: 500 },
      { text: '对。', timeStartMs: 1000, timeEndMs: 1500 },
    ]);
  });
});
