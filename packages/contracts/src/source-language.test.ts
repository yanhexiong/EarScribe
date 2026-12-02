import { expect, it } from 'vitest';
import { hasChinese, splitSourceChinese } from './source-language.js';

it.each([
  ['…life story first.对。', '…life story first.', '对。'],
  ['对，就是这样。 That is it.', 'That is it.', '对，就是这样。'],
  ['He said “wait…” and left — fast.', 'He said “wait…” and left — fast.', ''],
  ['（笑） Okay , fine.', 'Okay, fine.', '（笑）'],
  ['Yeah.\n对。', 'Yeah.', '对。'],
])('splits Chinese source runs from %j', (source, english, chinese) => {
  expect(splitSourceChinese(source)).toEqual({ english, chinese });
  expect(hasChinese(english)).toBe(false);
});

it('does not classify non-Han punctuation as Chinese by itself', () => {
  expect(hasChinese('“wait…” — fast')).toBe(false);
  expect(splitSourceChinese('“wait…” — fast')).toEqual({ english: '“wait…” — fast', chinese: '' });
});
