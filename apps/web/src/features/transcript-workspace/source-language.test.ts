import { describe, expect, it } from 'vitest';
import type { Segment } from '@listening/contracts';
import { cleanSourceChinese, hasChinese, splitSourceChinese } from './source-language';
import type { EditableTranscriptSegment } from './review-workspace-types';

function editable(id: string, text: string, translationDraft = ''): EditableTranscriptSegment {
  const source: Segment = {
    id,
    revisionId: 'revision',
    ordinal: 0,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs: 0,
    timeEndMs: 1000,
    alignmentStatus: 'aligned',
    excludedFromExercises: false,
    createdAt: '2026-11-02T00:00:00.000Z',
  };
  return { id, text, startMs: 0, endMs: 1000, excluded: false, source, translationDraft };
}

describe('Chinese in English source text', () => {
  it.each([
    [
      "without scrolling past the author's life story first.对。",
      "without scrolling past the author's life story first.",
      '对。',
    ],
    ['对，就是这样。 That is it.', 'That is it.', '对，就是这样。'],
    ['We have 3 dogs 我们有3只狗。', 'We have 3 dogs', '我们有3只狗。'],
    ['He said “wait…” and left — fast.', 'He said “wait…” and left — fast.', ''],
    ['（笑） Okay , fine.', 'Okay, fine.', '（笑）'],
    ['只有中文。', '', '只有中文。'],
  ])('splits %j', (text, english, chinese) => {
    expect(splitSourceChinese(text)).toEqual({ english, chinese });
    expect(hasChinese(text)).toBe(chinese !== '');
  });

  it('moves a fragment into an empty translation, drops it beside an existing one and removes Chinese-only rows', () => {
    const rows = [
      editable('a', 'First line.对。'),
      editable('b', 'Second line. 第二行。', '第二行的译文'),
      editable('c', '纯中文的一行。'),
      editable('d', 'Clean line.'),
      { ...editable('e', '排除的中文'), excluded: true },
    ];
    const result = cleanSourceChinese(rows);
    expect(result).toMatchObject({ moved: 1, dropped: 1, removed: 1 });
    expect(result.segments.map((row) => [row.id, row.text, row.translationDraft])).toEqual([
      ['a', 'First line.', '对。'],
      ['b', 'Second line.', '第二行的译文'],
      ['d', 'Clean line.', ''],
      ['e', '排除的中文', ''],
    ]);
    expect(result.segments[0]).toMatchObject({ translationNeedsReview: true });
    expect(result.segments[2]).toBe(rows[3]);
    expect(cleanSourceChinese(rows, new Set(['b'])).segments).toHaveLength(5);
  });
});
