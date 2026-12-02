import { describe, expect, it } from 'vitest';
import { remapTextRanges } from './remap-text-ranges';

function range(text: string, answer: string, start = text.indexOf(answer)) {
  return { startOffset: start, endOffset: start + answer.length, answer };
}
describe('transcript correction preserves unchanged cloze answers', () => {
  it('moves the blank after inserted words without changing its answer', () => {
    const before = 'They packed fresh fruit in large baskets.';
    const after = 'They packed very fresh fruit in large baskets.';
    expect(remapTextRanges(before, after, [range(before, 'large')])).toEqual([
      range(after, 'large'),
    ]);
  });
  it('removes edited answers but retains other blanks in the same sentence', () => {
    const before = 'The small dog likes fresh fruit.';
    const after = 'The small dogs like fresh fruit.';
    expect(
      remapTextRanges(before, after, [range(before, 'dog'), range(before, 'fresh fruit')]),
    ).toEqual([range(after, 'fresh fruit')]);
  });
  it('preserves the second repeated word and UTF-16 offsets after emoji', () => {
    const before = '📖 We read and read again.';
    const after = '📖 Today we read and read again.';
    expect(
      remapTextRanges(before, after, [range(before, 'read', before.lastIndexOf('read'))]),
    ).toEqual([range(after, 'read', after.lastIndexOf('read'))]);
  });
  it('invalidates a changed phrase and newly joined possessive', () => {
    const before = 'My dog likes fresh fruit.';
    const after = "My dog's toy likes fresh local fruit.";
    expect(
      remapTextRanges(before, after, [range(before, 'dog'), range(before, 'fresh fruit')]),
    ).toEqual([]);
  });
});
