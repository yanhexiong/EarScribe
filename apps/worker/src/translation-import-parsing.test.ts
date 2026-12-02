import { createDefaultTextParser } from '@listening/materials';
import { describe, expect, it } from 'vitest';
import { parseTranslationSubtitle } from './translation-import-parsing.js';

describe('subtitle translation import parsing', () => {
  it('extracts the Chinese line from a bilingual SRT cue without retaining English', async () => {
    const cues = await parseTranslationSubtitle(
      createDefaultTextParser(),
      {
        kind: 'subtitle_file',
        fileName: 'bilingual.srt',
        text: '1\n00:00:00,000 --> 00:00:01,000\nYeah.\n对。\n',
      },
      null,
      '/tmp',
      new AbortController().signal,
    );

    expect(cues).toEqual([{ text: '对。', timeStartMs: 0, timeEndMs: 1000 }]);
  });

  it('accepts a Chinese-only VTT cue', async () => {
    const cues = await parseTranslationSubtitle(
      createDefaultTextParser(),
      {
        kind: 'subtitle_file',
        fileName: 'zh.vtt',
        text: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n就是这样。\n',
      },
      null,
      '/tmp',
      new AbortController().signal,
    );

    expect(cues).toEqual([{ text: '就是这样。', timeStartMs: 1000, timeEndMs: 2500 }]);
  });

  it('extracts Chinese from an ASS bilingual dialogue line', async () => {
    const cues = await parseTranslationSubtitle(
      createDefaultTextParser(),
      {
        kind: 'subtitle_file',
        fileName: 'bilingual.ass',
        text: [
          '[Script Info]',
          'ScriptType: v4.00+',
          '[V4+ Styles]',
          'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
          'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1',
          '[Events]',
          'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
          'Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,Yeah.\\N对。',
        ].join('\n'),
      },
      null,
      '/tmp',
      new AbortController().signal,
    );

    expect(cues).toEqual([{ text: '对。', timeStartMs: 0, timeEndMs: 1000 }]);
  });
});
