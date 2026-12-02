import { expect, it } from 'vitest';
import { supplementSubtitleObservations } from './subtitle-observation-sampling.js';
import { mergeLocalSubtitleFrames } from './subtitle-cleanup.js';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
const frame = (
  atMs: number,
  text = 'This is a clear subtitle.',
  group = 0,
): SubtitleOcrPreviewFrame => ({
  atMs,
  recognitionAtMs: atMs,
  visualGroupStartMs: group,
  cropUrl: null,
  lines: [{ text, confidence: 0.99, kept: true, language: 'en' }],
});
it('adds independent observations inside a visual group without adding timing samples', async () => {
  const input = [frame(0), { ...frame(250), recognitionAtMs: 0 }, frame(500)];
  const result = await supplementSubtitleObservations(input, 750, async (requests) =>
    requests.map((r) => ({ ...frame(r.atMs), ...r })),
  );
  expect(result.requests).toEqual([{ atMs: 250, visualGroupStartMs: 0 }]);
  expect(result.frames.filter((f) => !f.observationOnly).map((f) => f.atMs)).toEqual([0, 250, 500]);
  expect(result.counts).toEqual([3]);
  expect(mergeLocalSubtitleFrames(result.frames, 250, 750).cues).toHaveLength(1);
});
it('samples actual sub-grid frames for short captions, and rejects mismatched timestamps', async () => {
  const requests: number[] = [];
  const r = await supplementSubtitleObservations([frame(0)], 250, async (rs) => {
    requests.push(...rs.map((r) => r.atMs));
    return rs.map((r) => frame(r.atMs));
  });
  expect(new Set(requests).size).toBe(2);
  expect(requests.every((t) => t > 0 && t < 250)).toBe(true);
  expect(r.counts).toEqual([3]);
  await expect(
    supplementSubtitleObservations([frame(0)], 250, async () => [frame(999)]),
  ).rejects.toThrow('timestamps');
});
it('noise requires independent visual support and keeps real I/a and repeats', () => {
  const good = "and we'll also have a link available";
  const bad = "and we'll I also have a link available";
  expect(
    mergeLocalSubtitleFrames(
      [frame(0, good), frame(250, good), frame(500, bad)],
      250,
      750,
    ).cues.map((c) => c.text),
  ).toEqual([good]);
  const copied = [frame(0, good), { ...frame(250, good), recognitionAtMs: 0 }, frame(500, bad)];
  expect(mergeLocalSubtitleFrames(copied, 250, 750).cues.some((c) => c.text === bad)).toBe(true);
  const real = [
    frame(0, 'I think this is quite good'),
    frame(250, 'I think this is quite good'),
    frame(500, 'think this is quite good'),
  ];
  expect(mergeLocalSubtitleFrames(real, 250, 750).cues).toHaveLength(2);
  const repeated = [frame(0, 'No.'), { ...frame(250, ''), lines: [] }, frame(500, 'No.', 500)];
  expect(mergeLocalSubtitleFrames(repeated, 250, 750).cues).toHaveLength(2);
});
it('extra shots cannot rewrite short caption or logo text into duplicate cues', () => {
  const r = mergeLocalSubtitleFrames(
    [
      frame(0, 'TKEM'),
      { ...frame(83, 'TVEM'), observationOnly: true },
      { ...frame(167, 'TVEM'), observationOnly: true },
    ],
    250,
    250,
  );
  expect(r.cues.map((c) => c.text)).toEqual(['TKEM']);
});
it('rejects an unrelated next-caption shot as a consensus for the previous visual group', () => {
  const f = frame(0, 'This is the original sentence.');
  const result = mergeLocalSubtitleFrames(
    [
      f,
      { ...frame(83, 'Now a completely different caption starts.'), observationOnly: true },
      { ...frame(167, 'Now a completely different caption starts.'), observationOnly: true },
    ],
    250,
    250,
  );
  expect(result.cues.map((c) => c.text)).toEqual([f.lines[0]!.text]);
});
it('recognizes every grid frame in a weak group rather than propagating a poor seed', async () => {
  const fs = [0, 250, 500, 750].map((atMs) => ({
    ...frame(atMs, 'unreadable'),
    recognitionAtMs: atMs === 750 ? 750 : 0,
    lines: [{ text: 'unreadable', language: 'en' as const, kept: true, confidence: 0.5 }],
  }));
  const r = await supplementSubtitleObservations(fs, 1000, async (requests) =>
    requests.map(({ atMs }) => ({ ...frame(atMs, 'unreadable'), lines: fs[0]!.lines })),
  );
  expect(r.requests.map((x) => x.atMs)).toEqual(expect.arrayContaining([250, 500]));
  expect(
    r.frames.filter((f) => !f.observationOnly).every((f) => f.recognitionAtMs === f.atMs),
  ).toBe(true);
});
it('fits three physical observations inside a final interval shorter than the sampling step', async () => {
  const r = await supplementSubtitleObservations([frame(0)], 100, async (requests) =>
    requests.map((x) => frame(x.atMs)),
  );
  expect(r.requests.map((r) => r.atMs)).toEqual([33, 67]);
  expect(r.counts).toEqual([3]);
});
