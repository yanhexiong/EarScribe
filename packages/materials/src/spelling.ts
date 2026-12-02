import dictionary from 'dictionary-en';
import nspell from 'nspell';
import frequencyWords from './data/wordninja-frequency.json';
import type { TranscriptSpellingCheck, TranscriptSpellingIssue } from '@listening/contracts';

const frequencyRanks = new Map(frequencyWords.map((word, index) => [word, index + 1]));
let checker: ReturnType<typeof nspell> | undefined;
// Spoken English in subtitle material is not necessarily a dictionary spelling error.
const spokenWords = new Set(['gonna', 'wanna', 'gotta', 'kinda', 'sorta', 'lemme', 'gimme']);

/** One Hunspell checker per process (~16 MiB), built on first use and shared with answer analysis. */
export function englishSpellChecker(): ReturnType<typeof nspell> {
  return (checker ??= nspell(dictionary));
}

/** Dictionary evidence for preserving real lexical edits during local OCR consensus. */
export function isKnownEnglishWord(word: string): boolean {
  const spell = englishSpellChecker();
  return (
    spokenWords.has(word.toLowerCase()) || spell.correct(word) || spell.correct(word.toLowerCase())
  );
}

/** Hunspell-backed evidence for authoring, never a replacement for a human correction. */
export function checkTranscriptSpelling(text: string): TranscriptSpellingCheck {
  const spell = englishSpellChecker();
  const known = new Map<string, boolean>();
  const correct = (word: string) => {
    if (!known.has(word)) known.set(word, spell.correct(word) || spell.correct(word.toLowerCase()));
    return known.get(word)!;
  };
  const candidates = new Map<
    string,
    Omit<TranscriptSpellingIssue, 'startOffset' | 'endOffset' | 'original'> | null
  >();
  const issues: TranscriptSpellingIssue[] = [];
  let checkedWordCount = 0;
  for (const match of text.matchAll(/[A-Za-z]+(?:['’][A-Za-z]+)*/gu)) {
    const original = match[0],
      startOffset = match.index,
      endOffset = startOffset + original.length;
    // Do not spell-check pieces of model identifiers, URLs, or mixed-language words.
    if (
      /[\p{L}\p{N}_/@]/u.test(text[startOffset - 1] ?? '') ||
      /[\p{L}\p{N}_/@]/u.test(text[endOffset] ?? '')
    )
      continue;
    checkedWordCount++;
    const word = original.replaceAll('’', "'");
    if (!candidates.has(word)) {
      if (correct(word) || spokenWords.has(word.toLowerCase())) candidates.set(word, null);
      else {
        const joined = splitJoinedEnglishWord(word, correct).map((candidate) =>
          candidate.parts.join(' '),
        );
        const suggestions = word.length <= 32 ? spell.suggest(word).slice(0, 5) : [];
        candidates.set(word, {
          kind: joined.length ? 'joined_words' : 'possible_spelling',
          suggestions: [...new Set([...joined, ...suggestions])].slice(0, 5),
        });
      }
    }
    const candidate = candidates.get(word);
    if (candidate) issues.push({ startOffset, endOffset, original, ...candidate });
  }
  return { engine: 'nspell-dictionary-en', checkedWordCount, issues };
}

interface WordSplit {
  parts: string[];
  cost: number;
}
/** Frequency-weighted word-break DP; see data/README.md for the public Wordninja corpus. */
function splitJoinedEnglishWord(word: string, correct: (word: string) => boolean): WordSplit[] {
  if (word.length > 128 || !/^[A-Za-z]+(?:['’][A-Za-z]+)*$/u.test(word)) return [];
  const paths = new Map<number, WordSplit[]>();
  const split = (offset: number): WordSplit[] => {
    if (offset === word.length) return [{ parts: [], cost: 0 }];
    if (paths.has(offset)) return paths.get(offset)!;
    const best: WordSplit[] = [];
    for (let end = offset + 1; end <= word.length; end++) {
      const part = word.slice(offset, end);
      if (
        (part.length === 1 && !['a', 'A', 'I'].includes(part)) ||
        !/^[A-Za-z]+(?:['’][A-Za-z]+)*$/u.test(part) ||
        !correct(part)
      )
        continue;
      for (const tail of split(end)) {
        const rank = frequencyRanks.get(part.toLowerCase()) ?? 400_000;
        const cost = Math.log(rank * Math.log(frequencyWords.length)) + tail.cost;
        best.push({ parts: [part, ...tail.parts], cost });
      }
    }
    const ranked = best.sort((a, b) => a.cost - b.cost).slice(0, 5);
    paths.set(offset, ranked);
    return ranked;
  };
  return split(0).filter((candidate) => candidate.parts.length > 1);
}

/** Restore missing spaces while preserving every non-space character. */
export function repairOcrSpacing(text: string): {
  text: string;
  originalText: string;
  repairedCount: number;
} {
  const spell = englishSpellChecker();
  const correct = (word: string) =>
    spell.correct(word) || spell.correct(word.toLowerCase()) || spokenWords.has(word.toLowerCase());
  const cache = new Map<string, string>();
  let repairedCount = 0;
  let repaired = text.replace(
    /[A-Za-z]+(?:['’][A-Za-z]+)*/gu,
    (original: string, offset: number) => {
      if (
        /[\p{L}\p{N}_/@-]/u.test(text[offset - 1] ?? '') ||
        /[\p{L}\p{N}_/@-]/u.test(text[offset + original.length] ?? '')
      )
        return original;
      if (cache.has(original)) {
        const result = cache.get(original)!;
        if (result !== original) repairedCount++;
        return result;
      }
      const word = original.replaceAll('’', "'");
      let result = original;
      if (word.length >= 10 && !correct(word) && !/^[A-Z]+$/u.test(word)) {
        const candidates = splitJoinedEnglishWord(word, correct);
        const best = candidates[0];
        // Require a clear frequency lead over alternative valid splits, not just dictionary membership.
        if (best && (!candidates[1] || candidates[1].cost - best.cost >= Math.log(8))) {
          let position = 0;
          result = best.parts
            .map((part) => {
              const value = original.slice(position, position + part.length);
              position += part.length;
              return value;
            })
            .join(' ');
        }
      }
      cache.set(original, result);
      if (result !== original) repairedCount++;
      return result;
    },
  );
  // Restore the obvious missing separator after an English comma/semicolon/colon.
  repaired = repaired.replace(/([A-Za-z][,;:])(?=[A-Za-z])/gu, '$1 ');
  return { text: repaired, originalText: text, repairedCount };
}

/** Public Wordninja frequency corpus plus Hunspell, used only with observed split evidence. */
export function isFrequentEnglishWord(word: string): boolean {
  return (
    (word.length > 1 || /^[aAiI]$/.test(word)) &&
    (frequencyRanks.get(word.toLowerCase()) ?? Infinity) <= 10000 &&
    isKnownEnglishWord(word)
  );
}
