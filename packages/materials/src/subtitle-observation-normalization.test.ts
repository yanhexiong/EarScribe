import { expect, it } from 'vitest';
import {
  normalizeSubtitlePunctuation,
  normalizeSubtitleObservations,
  isSupportedNoiseVariant,
} from './subtitle-observation-normalization.js';
const f = (atMs: number, text: string, group = 0) => ({
  atMs,
  recognitionAtMs: atMs,
  visualGroupStartMs: group,
  cropUrl: null,
  lines: [{ text, confidence: 0.99, language: 'en' as const, kept: true }],
});
it('normalizes dictionary word separators while preserving compounds and grammar', () => {
  expect(normalizeSubtitlePunctuation(`only-so'many a-link and-cooling and"even`)).toBe(
    'only so many a link and cooling and even',
  );
  for (const text of [
    'six-core',
    'non-critical',
    "James's",
    "don't",
    'high-speed',
    'dial-up',
    'A-BLOCK',
  ])
    expect(normalizeSubtitlePunctuation(text)).toBe(text);
});
it('splits a uniquely supported frequent pair, but not an unobserved guess', () => {
  const r = normalizeSubtitleObservations([
    f(0, 'They andare still maintained.'),
    f(250, 'They and are still maintained.'),
  ]);
  expect(r.frames[0]!.lines[0]!.text).toBe('They and are still maintained.');
  expect(
    normalizeSubtitleObservations([
      f(0, 'They andare still maintained.'),
      f(250, 'They and are still maintained.', 250),
    ]).frames[0]!.lines[0]!.text,
  ).toContain('andare');
  expect(r.frames[0]!.lines[0]!.rawText).toContain('andare');
});
it('recognizes restricted noise without erasing I/a, negation or different numbers', () => {
  expect(
    isSupportedNoiseVariant(
      "No we are at James's I house today",
      "No we are at James's house today",
    ),
  ).toBe(true);
  expect(
    isSupportedNoiseVariant("and we'll I also have a link", "and we'll also have a link"),
  ).toBe(true);
  expect(
    isSupportedNoiseVariant(
      'x Cyberpunk is a very demanding game',
      'Cyberpunk is a very demanding game',
    ),
  ).toBe(true);
  for (const [a, b] of [
    ['I think this is quite good', 'think this is quite good'],
    ['This is a very good game', 'This is very good game'],
    ['because I think this is quite good', 'because think this is quite good'],
    ['We should not go home now', 'We should go home now'],
  ])
    expect(isSupportedNoiseVariant(a!, b!)).toBe(false);
});
it('does not split an apostrophe fragment or reclassify a mixed-case background name', () => {
  const r = normalizeSubtitleObservations([
    f(0, "but itbut'some people are here"),
    f(250, "but it but'some people are here"),
    f(500, 'ManagementHey everyone'),
  ]);
  expect(r.frames[0]!.lines[0]!.text).toContain("itbut'some");
  expect(r.frames[2]!.lines[0]!.text).toBe('ManagementHey everyone');
});
