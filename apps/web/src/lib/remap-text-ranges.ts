import { diffWordsWithSpace } from 'diff';

/** Retain only ranges whose full answer survives unchanged in the edited transcript. */
export function remapTextRanges<
  T extends { startOffset: number; endOffset: number; answer: string },
>(before: string, after: string, ranges: T[]): T[] {
  let oldOffset = 0;
  let newOffset = 0;
  const unchanged: Array<{ start: number; end: number; shift: number }> = [];
  for (const part of diffWordsWithSpace(before, after)) {
    if (!part.added && !part.removed) {
      unchanged.push({
        start: oldOffset,
        end: oldOffset + part.value.length,
        shift: newOffset - oldOffset,
      });
    }
    if (!part.added) oldOffset += part.value.length;
    if (!part.removed) newOffset += part.value.length;
  }
  const isWord = (value: string) => /[\p{L}\p{N}'’]/u.test(value);
  return ranges.flatMap((range) => {
    const run = unchanged.find(
      (part) => range.startOffset >= part.start && range.endOffset <= part.end,
    );
    if (!run) return [];
    const startOffset = range.startOffset + run.shift;
    const endOffset = range.endOffset + run.shift;
    if (after.slice(startOffset, endOffset) !== range.answer) return [];
    // Appending a suffix or joining a word must not leave a partial-word blank.
    if (
      (!isWord(before[range.startOffset - 1] ?? '') && isWord(after[startOffset - 1] ?? '')) ||
      (!isWord(before[range.endOffset] ?? '') && isWord(after[endOffset] ?? ''))
    )
      return [];
    return [{ ...range, startOffset, endOffset }];
  });
}
