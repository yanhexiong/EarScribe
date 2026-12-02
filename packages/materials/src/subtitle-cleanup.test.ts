import { expect, it } from 'vitest';
import {
  cleanLocalSubtitleFrames,
  mergeLocalSubtitleFrames,
  sortOcrReadingOrder,
} from './subtitle-cleanup.js';
import type { SubtitleOcrPreviewFrame, SubtitleOcrPreviewLine } from '@listening/contracts';
const line = (
  text: string,
  left = 0,
  top = 5,
  height = 30,
  confidence = 0.99,
): SubtitleOcrPreviewLine => ({
  text,
  confidence,
  kept: true,
  language: 'en',
  bounds: { left, top, right: left + 300, bottom: top + height },
});
const frame = (atMs: number, text: string, confidence = 0.99): SubtitleOcrPreviewFrame => ({
  atMs,
  cropUrl: null,
  lines: text ? [line(text, 0, 5, 30, confidence)] : [],
});
it('drops unsupported low-confidence short background in an unstable visual group', () => {
  const frames = [frame(0, ''), frame(250, 'e', 0.75), frame(500, 'te', 0.54), frame(750, '')].map(
    (f) => ({ ...f, recognitionAtMs: f.atMs, visualGroupStartMs: 0 }),
  );
  const extra = {
    ...frame(333, 'e', 0.76),
    recognitionAtMs: 333,
    visualGroupStartMs: 0,
    observationOnly: true,
  };
  const result = cleanLocalSubtitleFrames([...frames, extra]);
  expect(result.frames.flatMap((f) => f.lines.filter((l) => l.kept))).toHaveLength(0);
  expect(result.removed.every((r) => r.reason === 'unsupported_short_fragment')).toBe(true);
});
it('retains real short utterances, supported fragments, and short words in stable groups', () => {
  for (const word of ['I', 'a', 'OK', 'No.']) {
    expect(
      cleanLocalSubtitleFrames([{ ...frame(250, word, 0.7), visualGroupStartMs: 0 }]).frames[0]!
        .lines[0]!.kept,
    ).toBe(true);
  }
  const supported = [frame(0, 'te', 0.7), frame(250, 'te', 0.7)].map((f) => ({
    ...f,
    visualGroupStartMs: 0,
  }));
  expect(cleanLocalSubtitleFrames(supported).removed).toHaveLength(0);
  expect(
    cleanLocalSubtitleFrames(
      [frame(0, 'Normal subtitle'), frame(250, 'te', 0.7)].map((f) => ({
        ...f,
        visualGroupStartMs: 0,
      })),
    ).removed,
  ).toHaveLength(0);
  expect(cleanLocalSubtitleFrames([frame(0, 'te', 0.95)]).removed).toHaveLength(0);
});
it('reads a same-line right fragment after the left fragment despite a higher top edge', () => {
  const lines = [
    line('away thousands of chips', 500, 5),
    line('And AMD is just gonna throw', 100, 6),
    line('Second line', 100, 50),
  ];
  expect(sortOcrReadingOrder(lines).map((l) => l.text)).toEqual([
    'And AMD is just gonna throw',
    'away thousands of chips',
    'Second line',
  ]);
  expect(lines[0]!.text).toBe('away thousands of chips');
});
it('learns subtitle height and removes smaller background lines without mutating original evidence', () => {
  const frames = Array.from({ length: 8 }, (_, i) => ({
    ...frame(i * 250, 'This subtitle is a whole line.'),
    lines: [
      line('This subtitle is a whole line.'),
      line('webpage background prose', 400, 35, 10),
      line('example.com/docs', 20, 36, 10),
    ],
  }));
  const r = cleanLocalSubtitleFrames(frames);
  expect(r.removed).toHaveLength(16);
  expect(r.frames[0]!.lines.filter((l) => l.kept)).toHaveLength(1);
  expect(frames[0]!.lines.every((l) => l.kept)).toBe(true);
});
it('uses bilingual subtitle geometry to remove web rows and trim a glued prefix', () => {
  const captionText = 'on the previous second and third gen Apple TV 4K units as well.';
  const captionSpans: NonNullable<SubtitleOcrPreviewLine['wordSpans']> = [
    ['6.', 88, 107],
    ['C.m,', 107, 149],
    ['on', 149, 174],
    ['the', 181, 216],
    ['previous', 223, 309],
    ['second', 317, 389],
    ['and', 396, 435],
    ['third', 438, 487],
    ['gen', 499, 533],
    ['Apple', 541, 599],
    ['TV', 606, 631],
    ['4K', 643, 664],
    ['units', 676, 725],
    ['as', 732, 758],
    ['well.', 765, 814],
  ].map(
    ([text, left, right]) =>
      ({ text, left, right }) as {
        text: string;
        left: number;
        right: number;
      },
  );
  const frames: SubtitleOcrPreviewFrame[] = Array.from({ length: 20 }, (_, index) => {
    const actualCaption: SubtitleOcrPreviewLine = {
      ...line(index === 19 ? `6. C.m, ${captionText}` : captionText, index === 19 ? 88 : 150, 120),
      bounds: { left: index === 19 ? 88 : 150, top: 120, right: 814, bottom: 150 },
      ...(index === 19 ? { wordSpans: captionSpans } : {}),
    };
    return {
      atMs: index * 250,
      cropUrl: null,
      visualGroupStartMs: 0,
      lines: [
        ...(index === 18
          ? [
              {
                ...line('Product card pricing is displayed above the subtitles.', 90, 24, 38),
                bounds: { left: 90, top: 24, right: 880, bottom: 62 },
              },
            ]
          : []),
        {
          ...line('Legal disclaimer page content stays above subtitles.', 80, 31, 20),
          bounds: { left: 80, top: 31, right: 900, bottom: 51 },
        },
        {
          ...line('Smaller page footer overlaps the translation row.', 90, 90, 22),
          bounds: { left: 90, top: 90, right: 650, bottom: 112 },
        },
        {
          text: '中文字幕对应当前英文口播',
          confidence: 0.99,
          kept: false,
          language: 'zh' as const,
          bounds: { left: 150, top: 80, right: 810, bottom: 112 },
          translationEvidence: { useAsTranslation: true, needsReview: false, reasons: [] },
        },
        actualCaption,
      ],
    };
  });
  frames[0]!.lines.push({
    ...line('Please save this page for later.', 80, 120),
    bounds: { left: 80, top: 120, right: 140, bottom: 150 },
  });
  frames.push({
    atMs: 5_000,
    cropUrl: null,
    visualGroupStartMs: 0,
    lines: [
      {
        ...line('A small legal sentence above the translated caption.', 80, 31, 20),
        bounds: { left: 80, top: 31, right: 900, bottom: 51 },
      },
      {
        ...line('A second background line still above the caption.', 90, 90, 22),
        bounds: { left: 90, top: 90, right: 650, bottom: 112 },
      },
      {
        ...line('A web sidebar title beside the subtitle row.', 850, 120),
        bounds: { left: 850, top: 120, right: 930, bottom: 150 },
      },
      {
        text: '对应中文字幕在当前画面清晰可见',
        confidence: 0.99,
        kept: false,
        language: 'zh' as const,
        bounds: { left: 150, top: 80, right: 810, bottom: 112 },
        translationEvidence: { useAsTranslation: true, needsReview: false, reasons: [] },
      },
    ],
  });
  frames.push(
    {
      atMs: 5_250,
      cropUrl: null,
      visualGroupStartMs: 5_250,
      lines: [
        {
          ...line('Large page heading appears above the Chinese subtitle.', 150, 35),
          bounds: { left: 150, top: 35, right: 810, bottom: 65 },
        },
        {
          text: '对应的中文字幕出现在英文字幕下方',
          confidence: 0.99,
          kept: false,
          language: 'zh' as const,
          bounds: { left: 150, top: 80, right: 810, bottom: 112 },
          translationEvidence: { useAsTranslation: true, needsReview: false, reasons: [] },
        },
      ],
    },
    {
      atMs: 6_000,
      cropUrl: null,
      visualGroupStartMs: 6_000,
      lines: [
        {
          ...line('A real English caption remains below a background Chinese row.', 150, 120),
          bounds: { left: 150, top: 120, right: 810, bottom: 150 },
        },
        {
          text: 'Chinese text here is background, not a translation anchor.',
          confidence: 0.9,
          kept: false,
          language: 'zh' as const,
          bounds: { left: 150, top: 80, right: 810, bottom: 112 },
          translationEvidence: { useAsTranslation: false, needsReview: false, reasons: [] },
        },
      ],
    },
    {
      atMs: 6_250,
      cropUrl: null,
      lines: [
        {
          text: 'English remains when geometry is missing.',
          confidence: 0.95,
          kept: true,
          language: 'en' as const,
        },
      ],
    },
  );
  frames.push({
    atMs: 6_500,
    cropUrl: null,
    lines: [
      {
        ...line('A real caption remains', 300, 120),
        bounds: { left: 300, top: 120, right: 440, bottom: 150 },
      },
      {
        ...line('when Chinese OCR misses', 445, 120),
        bounds: { left: 445, top: 120, right: 600, bottom: 150 },
      },
      {
        ...line('Popular Posts', 770, 121, 28),
        bounds: { left: 770, top: 121, right: 832, bottom: 149 },
      },
    ],
  });
  frames.push({
    atMs: 6_750,
    cropUrl: null,
    lines: [
      {
        ...line('Why?', 447, 118),
        bounds: { left: 447, top: 118, right: 514, bottom: 148 },
      },
    ],
  });

  const result = cleanLocalSubtitleFrames(frames);
  const keptAtFirstFrame = result.frames[0]!.lines.filter((item) => item.kept);
  const keptAtMixedFrame = result.frames[19]!.lines.filter((item) => item.kept);

  expect(keptAtFirstFrame.map((item) => item.text)).toEqual([captionText]);
  expect(keptAtMixedFrame.map((item) => item.text)).toEqual([captionText]);
  expect(result.removed).toContainEqual({
    atMs: 0,
    text: 'Smaller page footer overlaps the translation row.',
    reason: 'outside_bilingual_caption_band',
  });
  expect(result.removed).toContainEqual({
    atMs: 0,
    text: 'Legal disclaimer page content stays above subtitles.',
    reason: 'small_background_text',
  });
  expect(result.removed).toContainEqual({
    atMs: 0,
    text: 'Please save this page for later.',
    reason: 'outside_bilingual_caption_band',
  });
  expect(result.frames[20]!.lines.filter((item) => item.kept)).toEqual([]);
  expect(result.removed).toContainEqual({
    atMs: 5_000,
    text: 'A second background line still above the caption.',
    reason: 'outside_bilingual_caption_band',
  });
  expect(result.removed).toContainEqual({
    atMs: 5_000,
    text: 'A web sidebar title beside the subtitle row.',
    reason: 'outside_bilingual_caption_band',
  });
  expect(result.removed).toContainEqual({
    atMs: 4_500,
    text: 'Product card pricing is displayed above the subtitles.',
    reason: 'outside_bilingual_caption_band',
  });
  expect(result.frames[21]!.lines.filter((item) => item.kept)).toEqual([]);
  expect(result.removed).toContainEqual({
    atMs: 5_250,
    text: 'Large page heading appears above the Chinese subtitle.',
    reason: 'outside_bilingual_caption_band',
  });
  expect(result.frames[22]!.lines.filter((item) => item.kept).map((item) => item.text)).toEqual([
    'A real English caption remains below a background Chinese row.',
  ]);
  expect(result.frames[23]!.lines.filter((item) => item.kept).map((item) => item.text)).toEqual([
    'English remains when geometry is missing.',
  ]);
  expect(result.frames[24]!.lines.filter((item) => item.kept).map((item) => item.text)).toEqual([
    'A real caption remains',
    'when Chinese OCR misses',
  ]);
  expect(result.removed).toContainEqual({
    atMs: 6_500,
    text: 'Popular Posts',
    reason: 'outside_bilingual_caption_band',
  });
  expect(result.frames[25]!.lines[0]!.kept).toBe(true);
  const reverseLayoutFrames: SubtitleOcrPreviewFrame[] = Array.from({ length: 20 }, (_, index) => ({
    atMs: index * 250,
    cropUrl: null,
    lines: [
      {
        ...line('An English caption appears above its Chinese translation.', 150, 35),
        bounds: { left: 150, top: 35, right: 810, bottom: 65 },
      },
      {
        text: '对应的中文字幕出现在英文字幕下方',
        confidence: 0.99,
        kept: false,
        language: 'zh',
        bounds: { left: 150, top: 80, right: 810, bottom: 112 },
        translationEvidence: { useAsTranslation: true, needsReview: false, reasons: [] },
      },
    ],
  }));
  const reverseLayout = cleanLocalSubtitleFrames(reverseLayoutFrames);
  expect(
    reverseLayout.frames.every((item) =>
      item.lines.some((captionLine) => captionLine.language === 'en' && captionLine.kept),
    ),
  ).toBe(true);
  expect(frames[19]!.lines.at(-1)!.text).toBe(`6. C.m, ${captionText}`);
});
it('keeps the previous cleanup path when no stable bilingual band can be learned', () => {
  const source: SubtitleOcrPreviewFrame[] = [
    {
      atMs: 0,
      cropUrl: null,
      lines: [
        {
          ...line('A page line without any bilingual layout evidence.', 600, 122, 28),
          bounds: { left: 600, top: 122, right: 900, bottom: 150 },
        },
      ],
    },
  ];
  expect(cleanLocalSubtitleFrames(source).frames[0]!.lines[0]!.kept).toBe(true);
});
it.each([
  ['I can hear the words.', 'a can hear the words.'],
  ['We should go now.', 'We should not go now.'],
  ['We have an RTX4090 now.', 'We have an RTX5090 now.'],
])('preserves meaningful lexical changes even in a single visual group: %s', (a, b) => {
  const frames = [frame(0, a), frame(250, a), frame(500, b), frame(750, b)].map((f) => ({
    ...f,
    visualGroupStartMs: 0,
  }));
  expect(mergeLocalSubtitleFrames(frames, 250, 1000).cues.map((c) => c.text)).toEqual([a, b]);
});
it('repairs a bracketed brief low-confidence corruption and retains a long real gap', () => {
  const a = 'from creating printed enclosures';
  const frames = [
    frame(0, a),
    frame(250, 'fromcreating printed enclosuresyacom', 0.75),
    frame(500, a),
    frame(750, ''),
    frame(1000, ''),
    frame(1250, ''),
    frame(1500, a),
  ];
  const r = mergeLocalSubtitleFrames(frames, 250, 1750);
  expect(r.cues.map((c) => c.text)).toEqual([a, a]);
  expect(r.cues[1]!.startMs).toBe(1500);
  expect(r.repairs.length + r.mergedVariants).toBeGreaterThan(0);
});
it('uses actual observed text for unchanged visual groups, while retaining Chinese translations', () => {
  const a = frame(0, 'A long subtitle with correct wording.');
  const b = frame(250, 'A long subtitle with correct w0rding.', 0.8);
  const c = frame(500, a.lines[0]!.text);
  const frames = [a, b, c].map((f) => ({
    ...f,
    visualGroupStartMs: 0,
    lines: [
      ...f.lines,
      { text: '中文译文', language: 'zh' as const, confidence: 0.9, kept: false },
    ],
  }));
  const r = mergeLocalSubtitleFrames(frames, 250, 750);
  expect(r.cues).toHaveLength(1);
  expect(r.cues[0]!.text).toBe(a.lines[0]!.text);
  expect(r.cues[0]!.translation).toBe('中文译文');
});
it('does not repair a blank between two short repeated utterances into continuous speech', () => {
  const result = mergeLocalSubtitleFrames(
    [frame(0, 'No.'), frame(250, ''), frame(500, 'No.')],
    250,
    750,
  );
  expect(result.cues.map((c) => [c.startMs, c.endMs])).toEqual([
    [0, 250],
    [500, 750],
  ]);
});
it('preserves short-utterance blanks even when visual grouping reused a keyframe', () => {
  const frames = [frame(0, 'No.'), frame(250, ''), frame(500, 'No.')].map((f) => ({
    ...f,
    visualGroupStartMs: 0,
  }));
  expect(mergeLocalSubtitleFrames(frames, 250, 750).cues.map((c) => [c.startMs, c.endMs])).toEqual([
    [0, 250],
    [500, 750],
  ]);
});

it('counts independent keyframe observations rather than their replicated duration', () => {
  const frames = [0, 250, 500, 750, 1000].map((atMs) => ({
    ...frame(
      atMs,
      atMs < 750
        ? 'A long subtitle with incorrect w0rding.'
        : 'A long subtitle with correct wording.',
      atMs < 750 ? 0.7 : 0.99,
    ),
    recognitionAtMs: atMs < 750 ? 0 : atMs,
    visualGroupStartMs: 0,
  }));
  const merged = mergeLocalSubtitleFrames(frames, 250, 1250);
  expect(merged.cues).toHaveLength(1);
  expect(merged.cues[0]).toMatchObject({
    text: 'A long subtitle with correct wording.',
    startMs: 0,
    endMs: 1250,
    count: 3,
  });
});

it('recovers a keyframe OCR dropout only when the unchanged visual group confirms the preceding caption', () => {
  const text = 'A complete subtitle remains visible throughout.';
  const frames = [
    frame(0, text),
    ...Array.from({ length: 8 }, (_, i) => ({
      ...frame((i + 1) * 250, i < 6 ? '' : text),
      recognitionAtMs: i < 3 ? 250 : i < 6 ? 1000 : 1750,
      visualGroupStartMs: 250,
    })),
  ];
  expect(mergeLocalSubtitleFrames(frames, 250, 2250).cues).toMatchObject([
    { text, startMs: 0, endMs: 2250 },
  ]);
  // A real blank visual group followed by a new group must retain the pause.
  frames[7]!.visualGroupStartMs = 1750;
  frames[8]!.visualGroupStartMs = 1750;
  expect(mergeLocalSubtitleFrames(frames, 250, 2250).cues).toHaveLength(2);
});
it('keeps a short inline word recognized in this frame and corroborated by an independent visual peer', () => {
  const fs = Array.from({ length: 8 }, (_, i) => ({
    ...frame(i * 250, 'is game compatibility.'),
    lines: [line('is game compatibility.', 430, 0, 36)],
    visualGroupStartMs: 0,
    recognitionAtMs: i * 250,
  }));
  fs[7]!.lines = [
    {
      ...line('game compatibility.', 462, 0, 41),
      bounds: { left: 462, right: 741, top: 0, bottom: 41 },
    },
    { ...line('is', 438, 9, 22), bounds: { left: 438, right: 476, top: 9, bottom: 31 } },
  ];
  expect(
    cleanLocalSubtitleFrames(fs)
      .frames[7]!.lines.filter((l) => l.kept)
      .map((l) => l.text),
  ).toEqual(['is', 'game compatibility.']);
  fs[7]!.lines[1]!.text = 'x';
  expect(cleanLocalSubtitleFrames(fs).frames[7]!.lines.find((l) => l.text === 'x')!.kept).toBe(
    false,
  );
  fs[7]!.lines[1]!.text = 'is';
  fs[7]!.lines[1]!.bounds = { left: 0, right: 30, top: 9, bottom: 31 };
  expect(cleanLocalSubtitleFrames(fs).frames[7]!.lines.find((l) => l.text === 'is')!.kept).toBe(
    false,
  );
});
it('bridges one unreadable animation frame between independently matching captions, without hiding numeric changes', () => {
  const text = 'A BC-250 plus a $60 SSD and a doorstop power supply';
  const f = [
    frame(0, text),
    frame(250, 'Ajddns JoMod dojsoop e pue ass 09$ e snjd osz=og V', 0.65),
    frame(500, text),
  ];
  expect(mergeLocalSubtitleFrames(f, 250, 750).cues.map((c) => c.text)).toEqual([text]);
  f[1] = frame(250, 'A BC-250 plus a $90 SSD and a doorstop power supply', 0.65);
  expect(mergeLocalSubtitleFrames(f, 250, 750).cues).toHaveLength(3);
});
it('does not rescue small suffix controls just because another OCR line also included them', () => {
  const fs = Array.from({ length: 8 }, (_, i) => ({
    ...frame(i * 250, 'Use the browser safely. Off'),
    lines: [line('Use the browser safely. Off', 100, 0, 36)],
    visualGroupStartMs: 0,
  }));
  fs[7]!.lines = [
    line('Use the browser safely.', 100, 0, 36),
    { ...line('Off', 405, 9, 20), bounds: { left: 405, right: 440, top: 9, bottom: 29 } },
  ];
  expect(cleanLocalSubtitleFrames(fs).frames[7]!.lines.find((l) => l.text === 'Off')!.kept).toBe(
    false,
  );
});
