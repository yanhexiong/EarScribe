const HAN = /\p{Script=Han}/u;

/**
 * A Chinese run follows the editor's source-language rule: Han characters with nearby CJK
 * and full-width punctuation. English curly quotes, ellipses, and dashes stay untouched unless
 * they occur inside a run that contains Han characters.
 */
const CHINESE_RUN =
  /[　-〿＀-￯]*\p{Script=Han}(?:[\p{Script=Han}　-〿＀-￯“”‘’…—·]|\d+(?=\p{Script=Han})|\s+(?=[\p{Script=Han}　-〿＀-￯]))*/gu;

export function hasChinese(text: string): boolean {
  return HAN.test(text);
}

/** Splits Han runs and their CJK punctuation from an English source line. */
export function splitSourceChinese(text: string): { english: string; chinese: string } {
  const chinese = (text.match(CHINESE_RUN) ?? []).join('');
  const english = text
    .replace(CHINESE_RUN, ' ')
    .replace(/\s+([,.;:!?])/gu, '$1')
    .replace(/\s{2,}/gu, ' ')
    .trim();
  return { english, chinese };
}
