import type { Segment, SegmentTranslation } from '@listening/contracts';
import { expect, it } from 'vitest';
import { renderSubRip, subtitleExportSegments } from './subrip-export.js';

function segment(
  id: string,
  timeStartMs: number | null,
  timeEndMs: number | null,
  text = id,
): Segment {
  return {
    id,
    revisionId: 'rev',
    ordinal: 0,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs,
    timeEndMs,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: '',
  };
}

function translation(segmentId: string, text: string): SegmentTranslation {
  return {
    segmentId,
    text,
    version: 1,
    source: 'subtitle',
    updatedAt: '',
  };
}

it('preserves exact chronological timestamps and sanitizes source and translation independently', () => {
  const { cues, skippedCount } = subtitleExportSegments(
    [
      { ...segment('later', 3_661_001, 3_662_012, '<i>Go</i>\n\nnow -->'), playbackStartMs: 0 },
      { ...segment('early', 0, 3001), excludedFromExercises: true },
      segment('empty', 3100, 3300, '<b> </b>'),
      segment('unpaired', 4000, null),
      segment('reverse', 7000, 6000),
      segment('fractional', 8000.5, 9000),
      { ...segment('cleared', 10_000, 11_000), timingCleared: true },
    ],
    [translation('later', '\ufeff{\\i1}走吧。\u0000\n别等！'), translation('early', '早点到。')],
  );
  expect(skippedCount).toBe(5);
  const file = (first: string, second: string) =>
    `1\r\n00:00:00,000 --> 00:00:03,001\r\n${first}\r\n\r\n2\r\n01:01:01,001 --> 01:01:02,012\r\n${second}\r\n`;
  expect(renderSubRip(cues, 'source')).toBe(file('early', 'Go now →'));
  expect(renderSubRip(cues, 'translation')).toBe(file('早点到。', '走吧。 别等！'));
  expect(renderSubRip(cues, 'bilingual-en-zh')).toBe(
    file('early\r\n早点到。', 'Go now →\r\n走吧。 别等！'),
  );
  expect(renderSubRip(cues, 'bilingual-zh-en')).toBe(
    file('早点到。\r\nearly', '走吧。 别等！\r\nGo now →'),
  );
});

it('omits untranslated sample cues and renumbers the remaining cues', () => {
  const { cues } = subtitleExportSegments(
    [segment('missing', 1, 2), segment('plain', 3, 4), segment('markup', 5, 6)],
    [translation('plain', '译文'), translation('markup', '<i></i>')],
  );
  expect(renderSubRip(cues, 'translation')).toBe('1\r\n00:00:00,003 --> 00:00:00,004\r\n译文\r\n');
  expect(renderSubRip([], 'source')).toBe('');
});
