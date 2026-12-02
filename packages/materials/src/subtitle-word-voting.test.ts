import { expect, it } from 'vitest';
import { voteSubtitleWords } from './subtitle-word-voting.js';
const cue = (text: string) => ({
  text,
  translation: '',
  startMs: 0,
  endMs: 1000,
  confidence: 0.95,
});
const frames = (texts: string[]) =>
  texts.map((text, i) => ({
    atMs: i * 100,
    cropUrl: null,
    lines: [{ text, kept: true, language: 'en' as const, confidence: 0.95 }],
  }));
it('recovers an article supported by multiple frames while combining word-level evidence', () => {
  const r = voteSubtitleWords(
    [cue('decent GPU with hardware tracing.')],
    frames([
      'a decent GPU with hardware tracing.',
      'a decent GPU with hardware tracing.',
      'decent GPU with hardware tracing.',
    ]),
  );
  expect(r.cues[0]!.text).toBe('a decent GPU with hardware tracing.');
  expect(r.changes[0]!.changedWords).toBe(1);
});
it('corrects independent OCR typos using majority slots, not a single representative', () => {
  const r = voteSubtitleWords(
    [cue('This qqqq has zzzz memory for all of our games.')],
    frames([
      'This card has zzzz memory for all of our games.',
      'This qqqq has enough memory for all of our games.',
      'This card has enough memory for all of our games.',
    ]),
  );
  expect(r.cues[0]!.text).toBe('This card has enough memory for all of our games.');
});
it('does not invent an article absent from every frame', () => {
  const text = 'decent GPU with hardware tracing.';
  expect(voteSubtitleWords([cue(text)], frames([text, text, text])).changes).toEqual([]);
});
it('preserves numbers and negation and does not absorb another caption', () => {
  const text = 'This is not the 1080p card.';
  expect(
    voteSubtitleWords(
      [cue(text)],
      frames(['This is the 1440p card.', 'This is the 1440p card.', text]),
    ).cues[0]!.text,
  ).toBe(text);
});
it('excludes background and rolling leftovers even if repeated', () => {
  const text = 'This card has enough memory.';
  const r = voteSubtitleWords(
    [cue(text)],
    frames([
      'GPU Specifications This card has enough memory.',
      'GPU Specifications This card has enough memory.',
      text,
    ]),
  );
  expect(r.changes).toEqual([]);
});
it('never votes across cue boundaries or from discarded geometry lines', () => {
  const text = 'decent GPU with hardware tracing.';
  const f = frames([text, text, text, 'a ' + text, 'a ' + text, 'a ' + text]);
  f.slice(3).forEach((x) => (x.lines[0]!.kept = false));
  expect(voteSubtitleWords([cue(text)], f).changes).toEqual([]);
  f.slice(3).forEach((x) => {
    x.lines[0]!.kept = true;
    x.atMs += 2000;
  });
  expect(voteSubtitleWords([cue(text)], f).changes).toEqual([]);
});

it('does not discard real words hidden behind OCR apostrophes or hyphens', () => {
  const text = "It's a space combat'game that's been running since 2002";
  expect(
    voteSubtitleWords(
      [cue(text)],
      frames([
        text,
        "It's a space combat game that's been running since 2002",
        "It's a space combat game that's been running since 2002",
      ]),
    ).changes,
  ).toEqual([]);
  const phrase = "So Wikipedia is actually kind'of'usable.";
  expect(
    voteSubtitleWords(
      [cue(phrase)],
      frames([
        phrase,
        'So Wikipedia is actually-kind of usable.',
        'So Wikipedia is actually-kind of usable.',
      ]),
    ).changes,
  ).toEqual([]);
});
it('does not treat reused frames as independent majority observations', () => {
  const text = 'decent GPU with hardware tracing.';
  const f = frames(['a ' + text, text, text, 'a ' + text, 'a ' + text]);
  const observed = f.map((x, i) => ({ ...x, recognitionAtMs: i >= 3 ? 0 : x.atMs }));
  expect(voteSubtitleWords([cue(text)], observed).changes).toEqual([]);
});
