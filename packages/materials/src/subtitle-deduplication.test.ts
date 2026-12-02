import { expect, it } from 'vitest';
import { deduplicateSubtitleCues } from './subtitle-deduplication.js';
const cue = (text: string, startMs: number, endMs: number, translation = '') => ({
  text,
  startMs,
  endMs,
  translation,
  confidence: 0.9,
});
it('rejoins brief blank/flicker gaps with union timing and translations', () => {
  const r = deduplicateSubtitleCues([
    cue('We need more storage.', 0, 1000, '我们需要'),
    cue('We need more storage.', 1250, 2000, '我们需要'),
  ]);
  expect(r.cues).toEqual([cue('We need more storage.', 0, 2000, '我们需要')]);
  expect(r.changes[0]?.reason).toBe('same_text');
});
it('preserves actual repetition after intervening subtitles and long pauses', () => {
  const text = 'We need more storage.';
  expect(
    deduplicateSubtitleCues([cue(text, 0, 1000), cue('Yes.', 1000, 1500), cue(text, 1500, 2500)])
      .cues,
  ).toHaveLength(3);
  expect(deduplicateSubtitleCues([cue(text, 0, 1000), cue(text, 2000, 3000)]).cues).toHaveLength(2);
});
it('joins scrolling overlap but preserves repetitions within a single cue', () => {
  const r = deduplicateSubtitleCues([
    cue('Today we need more storage for our files', 0, 1000),
    cue('more storage for our files and videos.', 1000, 2000),
  ]);
  expect(r.cues[0]?.text).toBe('Today we need more storage for our files and videos.');
  expect(r.changes[0]?.reason).toBe('rolling_overlap');
  expect(
    deduplicateSubtitleCues([cue('We need more storage We need more storage', 0, 1000)]).cues[0]
      ?.text,
  ).toBe('We need more storage We need more storage');
});
it('uses stable text for transient affixes but retains sustained lexical changes', () => {
  expect(
    deduplicateSubtitleCues([
      cue('X We need more storage for our files.', 0, 250),
      cue('A We need more storage for our files.', 250, 3000),
    ]).cues,
  ).toHaveLength(1);
  expect(
    deduplicateSubtitleCues([
      cue('I need more storage.', 0, 2000),
      cue('You need more storage.', 2000, 4000),
    ]).cues,
  ).toHaveLength(2);
  const r = deduplicateSubtitleCues([
    cue('We need more storage.', 0, 2000),
    cue('Windows Update We need more storage.', 2000, 2250),
  ]);
  expect(r.cues[0]?.text).toBe('We need more storage.');
});

it('rechecks a neighbor after a later OCR variant is replaced, without accumulating support for bad wording', () => {
  const input = [
    cue('9. Set thatimake the setup process a lot less intimidating', 0, 250),
    cue('Disthat make the setup processja lot less intimidating', 250, 500),
    cue('that make the setup process a lot less intimidating', 500, 2500),
  ];
  const result = deduplicateSubtitleCues(input);
  expect(result.cues).toHaveLength(1);
  expect(result.cues[0]?.text).toBe('that make the setup process a lot less intimidating');
  expect(deduplicateSubtitleCues(result.cues).changes).toEqual([]);
});

it('selects a translation variant rather than concatenating duplicate translations', () => {
  const r = deduplicateSubtitleCues([
    cue('We need more storage.', 0, 1000, '你好'),
    cue('We need more storage.', 1000, 2500, '你好。'),
  ]);
  expect(r.cues[0]?.translation).toBe('你好。');
});
it('retains supported extra words instead of choosing the longer-lived truncated cue', () => {
  const r = deduplicateSubtitleCues([
    cue('We need more storage.', 0, 4000, '我们需要更多存储'),
    cue('We need more storage for our files.', 4000, 5500, '我们需要更多存储来放文件'),
  ]);
  expect(r.cues[0]?.text).toBe('We need more storage for our files.');
  expect(r.cues[0]?.translation).toBe('我们需要更多存储来放文件');
});
it('preserves short repeated utterances separated by a blank frame', () => {
  for (const text of ['No.', 'Go!', 'Not now.']) {
    expect(deduplicateSubtitleCues([cue(text, 0, 500), cue(text, 750, 1250)]).cues).toHaveLength(2);
    expect(deduplicateSubtitleCues([cue(text, 0, 500), cue(text, 500, 1000)]).cues).toHaveLength(1);
  }
});
it('keeps a supported leading pronoun despite a shorter observation duration', () => {
  expect(
    deduplicateSubtitleCues([
      cue('I guess I could browse.', 0, 250),
      cue('guess I could browse.', 250, 1000),
    ]).cues[0]?.text,
  ).toBe('I guess I could browse.');
});
it('keeps representative translations for near text and removes overlap only for rolling captions', () => {
  const near = deduplicateSubtitleCues([
    cue('X We need more storage for our files.', 0, 250, '旧译文'),
    cue('A We need more storage for our files.', 250, 2000, '新译文'),
  ]);
  expect(near.cues[0]?.translation).toBe('新译文');
  const rolling = deduplicateSubtitleCues([
    cue('Today we need more storage for our files', 0, 1000, '今天我们需要更多存储'),
    cue('more storage for our files and videos.', 1000, 2000, '更多存储放文件和视频'),
  ]);
  expect(rolling.cues[0]?.translation).toBe('今天我们需要更多存储放文件和视频');
});
it('does not prefer readable background prefixes over the supported subtitle', () => {
  const pairs = [
    [
      cue("Oh my God, there it is. It's right there.", 0, 1250),
      cue("Windows Update Oh my God, there it is. It's right there.", 1250, 1750),
    ],
    [
      cue('that will display web pages as, well, text.', 0, 1500),
      cue('THE text-based web browser. that will display web pages as, well, text.', 1500, 2750),
    ],
    [
      cue('T-shirt Long Sleeve Wow, that is something.', 0, 1000),
      cue('Wow, that is something.', 1000, 4250),
    ],
  ];
  for (const pair of pairs)
    expect(deduplicateSubtitleCues(pair).cues[0]?.text).toBe(
      pair.find(
        (c) =>
          !c.text.startsWith('Windows Update') &&
          !c.text.startsWith('THE ') &&
          !c.text.startsWith('T-shirt'),
      )?.text,
    );
});
it('collapses brief damaged prefixes of a stable caption instead of repeating the sentence three times', () => {
  const result = deduplicateSubtitleCues([
    cue(
      'GPU Specific a ode cent 1080p class GPU with support for hardware ray tracing,',
      51000,
      51250,
    ),
    cue('lecent 1080p support for hardware ray tracing,', 51250, 51500),
    cue('1080pclass GPU with support for hardware ray tracing,', 51500, 51750),
    cue('decent 1080p class GPU with support for hardware ray tracing,', 51750, 55250),
  ]);
  expect(result.cues).toHaveLength(1);
  expect(result.cues[0]?.text).toBe(
    'decent 1080p class GPU with support for hardware ray tracing,',
  );
  expect(result.cues[0]).toMatchObject({ startMs: 51000, endMs: 55250 });
});
it('retains meaningful numeric and negation changes instead of treating them as damaged prefixes', () => {
  for (const [a, b] of [
    [
      '1080p class GPU with support for hardware ray tracing,',
      '1440p class GPU with support for hardware ray tracing,',
    ],
    [
      'We do not need more space for all of our files.',
      'We do need more space for all of our files.',
    ],
  ])
    expect(deduplicateSubtitleCues([cue(a, 0, 250), cue(b, 250, 4000)]).cues).toHaveLength(2);
});
