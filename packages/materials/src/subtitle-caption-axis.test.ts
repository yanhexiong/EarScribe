import { expect, it } from 'vitest';
import { cleanLocalSubtitleFrames } from './subtitle-cleanup.js';
import type { SubtitleOcrPreviewFrame, SubtitleOcrPreviewLine } from '@listening/contracts';

type Span = { text: string; left: number; right: number };
const caption = (
  text: string,
  left: number,
  right: number,
  wordSpans?: Span[],
  confidence = 0.99,
): SubtitleOcrPreviewLine => ({
  text,
  confidence,
  kept: true,
  language: 'en',
  bounds: { left, top: 2, right, bottom: 39 },
  ...(wordSpans ? { wordSpans } : {}),
});
const at = (atMs: number, ...lines: SubtitleOcrPreviewLine[]): SubtitleOcrPreviewFrame => ({
  atMs,
  recognitionAtMs: atMs,
  cropUrl: null,
  lines,
});
/** Centred captions (centre 589) every second, far from the frames under test. */
const centred = [
  ...Array.from({ length: 30 }, (_, i) =>
    at(1_000_000 + i * 1000, caption(`centred caption number ${i} for the axis`, 389, 789)),
  ),
  // One caption spanning the whole selected region fixes its right edge at 1177.
  at(
    1_100_000,
    caption('a long caption that spans the full width of the selected region', 1, 1177),
  ),
];
const kept = (frames: SubtitleOcrPreviewFrame[], atMs: number) =>
  frames
    .find((f) => f.atMs === atMs)!
    .lines.filter((l) => l.kept)
    .map((l) => l.text);

// Real BV1ceYR65ERT 274.5 s: a terminal's "Press Enter to return to the" sits on the caption row.
const glued: Span[] = [
  ['to', 36, 54],
  ['return', 54, 102],
  ['to', 102, 121],
  ['thebut', 125, 194],
  ['we', 203, 236],
  ['also', 252, 302],
  ['managed', 318, 440],
  ['to', 450, 476],
  ['get', 492, 531],
  ['the', 540, 585],
  ['full', 595, 645],
  ['40', 649, 681],
  ['CUs', 697, 747],
  ['of', 757, 783],
  ['our', 793, 838],
  ['GPU', 853, 904],
  ['working.', 920, 1033],
].map(([text, left, right]) => ({ text, left, right }) as Span);

it('cuts page text glued beside a centred caption at the glued token', () => {
  const text = glued.map((w) => w.text).join(' ');
  const result = cleanLocalSubtitleFrames([
    ...centred,
    at(274_500, caption(text, 28, 1033, glued)),
  ]);
  expect(kept(result.frames, 274_500)).toEqual([
    'but we also managed to get the full 40 CUs of our GPU working.',
  ]);
  const line = result.frames.find((f) => f.atMs === 274_500)!.lines[0]!;
  expect(line.rawText).toBe(text);
  expect(line.bounds!.left).toBeGreaterThan(140);
  expect(result.removed).toContainEqual({
    atMs: 274_500,
    text: 'to return to the',
    reason: 'off_centre_affix',
  });
});

it('keeps a caption whose far words the detector missed (no background evidence)', () => {
  // Real 51.5 s: "a decent" was not detected, so the box is lopsided but every word is caption.
  const spans: Span[] = [
    ['1080pclass', 277, 430],
    ['GPU', 446, 492],
    ['with', 514, 566],
    ['support', 577, 684],
    ['for', 688, 727],
    ['hardware', 737, 866],
    ['ray', 876, 921],
    ['tracing,', 925, 1036],
  ].map(([text, left, right]) => ({ text, left, right }) as Span);
  const text = spans.map((w) => w.text).join(' ');
  const result = cleanLocalSubtitleFrames([
    ...centred,
    at(51_500, caption(text, 269, 1038, spans)),
  ]);
  expect(kept(result.frames, 51_500)).toEqual([text]);
});

it('keeps a shifted caption beside a banner but drops short logo rows off the centre', () => {
  const result = cleanLocalSubtitleFrames([
    ...centred,
    at(119_000, caption('So our new writer wired it all up for him', 623, 1177)),
    at(455_000, caption('LT', 995, 1047)),
    at(133_750, caption('Windows Update', 9, 141)),
  ]);
  expect(kept(result.frames, 119_000)).toEqual(['So our new writer wired it all up for him']);
  expect(kept(result.frames, 455_000)).toEqual([]);
  expect(kept(result.frames, 133_750)).toEqual([]);
});

it('does not trim when captions are not centred (no tight axis)', () => {
  const leftAligned = Array.from({ length: 30 }, (_, i) =>
    at(100_000 + i * 1000, caption(`left aligned caption number ${i} here`, 20, 300 + i * 25)),
  );
  const text = glued.map((w) => w.text).join(' ');
  const result = cleanLocalSubtitleFrames([
    ...leftAligned,
    at(274_500, caption(text, 28, 1033, glued)),
  ]);
  expect(result.captionCentre).toBeNull();
  expect(kept(result.frames, 274_500)).toEqual([text]);
});

it('drops a one-shot unknown word but keeps compounds and repeated names', () => {
  const result = cleanLocalSubtitleFrames([
    ...centred,
    at(273_250, caption('NUKEM', 465, 669, undefined, 0.86)),
    at(53_750, caption('special-interests', 480, 700, undefined, 0.9)),
    at(60_000, caption('Xbox', 540, 640, undefined, 0.9)),
    at(60_250, caption('Xbox', 540, 640, undefined, 0.9)),
  ]);
  expect(kept(result.frames, 273_250)).toEqual([]);
  expect(result.removed).toContainEqual({
    atMs: 273_250,
    text: 'NUKEM',
    reason: 'isolated_unknown_fragment',
  });
  expect(kept(result.frames, 53_750)).toEqual(['special-interests']);
  expect(kept(result.frames, 60_000)).toEqual(['Xbox']);
});

it('leaves a caption wider than the selected region untouched', () => {
  // Real 273.0 s: the caption runs past the right edge of the region, so the row is lopsided.
  const spans: Span[] = [
    ['nanaged', 51, 160],
    ['to', 170, 200],
    ['not', 210, 255],
    ['only', 265, 320],
    ['increase', 330, 440],
    ['the', 450, 500],
    ['operating', 508, 640],
    ['frequency', 648, 787],
    ['of', 798, 823],
    ['our', 834, 879],
    ['chip', 891, 941],
    ['to', 953, 978],
    ['two', 989, 1040],
    ['gigahert', 1056, 1174],
  ].map(([text, left, right]) => ({ text, left, right }) as Span);
  const text = spans.map((w) => w.text).join(' ');
  const wide = at(1_200_000, caption('a centred caption reaching the region edge', 2, 1177));
  const result = cleanLocalSubtitleFrames([
    ...centred,
    wide,
    at(273_000, caption(text, 51, 1174, spans)),
  ]);
  expect(kept(result.frames, 273_000)).toEqual([text]);
});
