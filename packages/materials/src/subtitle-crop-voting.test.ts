import { expect, it } from 'vitest';
import {
  isOnSubtitleLine,
  supplementCropWords,
  type CropObservation,
} from './subtitle-crop-voting.js';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
const bounds = { left: 10, top: 0, right: 300, bottom: 30 };
const normal = [0, 250].map((atMs) => ({
  atMs,
  cropUrl: null,
  lines: [{ text: 'This is not bad.', language: 'en', kept: true, confidence: 0.99, bounds }],
})) as SubtitleOcrPreviewFrame[];
const cue = { translation: '', confidence: 0.99, text: 'This is not bad.', startMs: 0, endMs: 500 };
const crops = (text: string): CropObservation[] =>
  [0, 250].map((atMs) => ({
    atMs,
    words: text.split(' ').map((text) => ({
      text,
      confidence: 0.95,
      bounds: { left: 20, top: 2, right: 40, bottom: 25 },
    })),
  }));
it('requires two independent crop observations inside the English line and aligned normal words', () => {
  expect(supplementCropWords([cue], normal, crops('This is not a bad.')).cues[0]!.text).toBe(
    'This is not a bad.',
  );
  expect(
    supplementCropWords([cue], normal, crops('This is not a bad.').slice(0, 1)).changes,
  ).toHaveLength(0);
  expect(
    supplementCropWords([cue], normal, [
      ...crops('This is not a bad.').slice(0, 1),
      ...crops('This is not a bad.').slice(0, 1),
    ]).changes,
  ).toHaveLength(0);
});
it('rejects background words outside normal bounds and never deletes negation', () => {
  const outside = crops('This is not a bad.');
  outside.forEach((c) => {
    c.words[3]!.bounds = { left: 400, right: 420, top: 2, bottom: 25 };
  });
  const result = supplementCropWords([cue], normal, outside);
  expect(result.changes).toHaveLength(0);
  expect(result.rejected).toHaveLength(2);
  expect(supplementCropWords([cue], normal, crops('This is a bad.')).cues[0]!.text).toBe(cue.text);
  expect(
    supplementCropWords([cue], normal, crops('Buy this This is not a bad.')).changes,
  ).toHaveLength(0);
});
it('accepts adjacent same-line words on either side, with bounded height, gap and overlap', () => {
  const line = { left: 166, right: 1038, top: 1, bottom: 41 };
  expect(isOnSubtitleLine({ left: 144, right: 158, top: 3, bottom: 35 }, line)).toBe(true);
  expect(isOnSubtitleLine({ left: 1044, right: 1058, top: 3, bottom: 35 }, line)).toBe(true);
  expect(isOnSubtitleLine({ left: 90, right: 105, top: 3, bottom: 35 }, line)).toBe(false);
  expect(isOnSubtitleLine({ left: 144, right: 158, top: 30, bottom: 62 }, line)).toBe(false);
  expect(isOnSubtitleLine({ left: 144, right: 158, top: 3, bottom: 23 }, line)).toBe(false);
  expect(isOnSubtitleLine({ left: 144, right: 158, top: 0, bottom: 60 }, line)).toBe(false);
});
it('recovers a clipped leading article only with two actual frames and all normal words', () => {
  const articleCue = { ...cue, text: 'six-core processor is here.' };
  const observations = crops('a six-core processor is here.');
  const frames = normal.map((f) => ({
    ...f,
    lines: [
      {
        ...f.lines[0]!,
        text: articleCue.text,
        bounds: { left: 50, top: 0, right: 300, bottom: 30 },
      },
    ],
  }));
  observations.forEach((f) =>
    f.words.forEach((w, i) => {
      w.bounds = { left: 25 + 45 * i, right: 42 + 45 * i, top: 2, bottom: 25 };
    }),
  );
  expect(supplementCropWords([articleCue], frames, observations).changes[0]?.after).toBe(
    'a six-core processor is here.',
  );
  expect(
    supplementCropWords([articleCue], frames, [observations[0]!, observations[0]!]).changes,
  ).toHaveLength(0);
});

it('plans bounded independent evidence only next to a smaller background box', async () => {
  const { planSubtitleCropObservations } = await import('./subtitle-crop-voting.js');
  const f = {
    atMs: 0,
    cropUrl: null,
    lines: [
      { ...normal[0]!.lines[0]!, bounds: { left: 50, right: 300, top: 0, bottom: 40 } },
      {
        ...normal[0]!.lines[0]!,
        text: 'example.com',
        bounds: { left: 0, right: 30, top: 20, bottom: 38 },
      },
    ],
  };
  expect(planSubtitleCropObservations([cue], [f, { ...f, atMs: 250, recognitionAtMs: 0 }])).toEqual(
    [0],
  );
  expect(planSubtitleCropObservations([cue], [{ ...f, lines: [f.lines[0]!] }])).toEqual([]);
  expect(planSubtitleCropObservations([cue], [{ ...f, observationOnly: true }])).toEqual([]);
});
