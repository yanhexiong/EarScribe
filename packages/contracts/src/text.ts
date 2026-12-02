const WORD_SEGMENTER = new Intl.Segmenter('en', { granularity: 'word' });

/** Counts lexical words while keeping contractions and abbreviations as single tokens. */
export function countWords(text: string): number {
  let count = 0;
  for (const segment of WORD_SEGMENTER.segment(text)) {
    if (segment.isWordLike) count += 1;
  }
  return count;
}
