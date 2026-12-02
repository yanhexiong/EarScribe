import { describe, expect, it } from 'vitest';
import { normalizeWhisperWords } from './local-transcription-words.js';

describe('normalizeWhisperWords', () => {
  it('keeps text and word timestamps in parity and clips small end rounding overflow', () => {
    const result = normalizeWhisperWords(
      [
        { text: 'Hello,', startMs: 0, endMs: 500, confidence: 0.9 },
        { text: 'world!', startMs: 500, endMs: 1050, confidence: 0.8 },
      ],
      'Hello, world!',
      1000,
      2000,
    );

    expect(result).toEqual({
      words: [
        { word: 'Hello,', startMs: 2000, endMs: 2500, confidence: 0.9 },
        { word: 'world!', startMs: 2500, endMs: 3000, confidence: 0.8 },
      ],
      clippedCount: 1,
      discardedCount: 0,
    });
  });

  it('rejects text and timestamp token mismatches rather than silently losing words', () => {
    expect(() =>
      normalizeWhisperWords(
        [{ text: 'hello', startMs: 0, endMs: 400, confidence: null }],
        'hello world',
        1000,
        0,
      ),
    ).toThrow('识别文本与词级时间戳内容不一致');
  });

  it('rejects large timestamp overflow and non-monotonic word order', () => {
    expect(() =>
      normalizeWhisperWords(
        [{ text: 'hello', startMs: 0, endMs: 1200, confidence: null }],
        'hello',
        1000,
        0,
      ),
    ).toThrow('超出音频范围');
    expect(() =>
      normalizeWhisperWords(
        [
          { text: 'first', startMs: 500, endMs: 700, confidence: null },
          { text: 'second', startMs: 100, endMs: 300, confidence: null },
        ],
        'first second',
        1000,
        0,
      ),
    ).toThrow('时间戳顺序');
  });
});
