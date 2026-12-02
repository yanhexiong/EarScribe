// Frequency ranks come from the Wordninja 2.0.0 MIT dataset documented in ../data/README.md.
import frequencyWords from '../data/wordninja-frequency.json';
import { isClozeTokenExcluded, tokenizeClozeText } from '../cloze.js';
import type { ClozeToken } from '../cloze.js';
import type { ClozeCandidate, RuleClozeOptions } from '../types.js';
import { REDUCED_PHRASES } from './tables/reduced-phrases.js';

export interface TokenRangeCandidate {
  candidate: ClozeCandidate;
  startTokenIndex: number;
  endTokenIndex: number;
  sentenceIndex: number;
  normalizedWords: string[];
}

const CONTENT_TAGS = new Set(['Noun', 'Verb', 'Adjective', 'Adverb']);
const FUNCTION_TAGS = new Set([
  'Determiner',
  'Preposition',
  'Conjunction',
  'Pronoun',
  'Auxiliary',
  'Copula',
  'Particle',
  'Negative',
  'Modal',
  'QuestionWord',
  'There',
]);
const INFLECTION_TAGS = new Set([
  'Plural',
  'PastTense',
  'Gerund',
  'ThirdPerson',
  'Participle',
  'Comparative',
  'Superlative',
]);
const wordRanks = new Map<string, number>(frequencyWords.map((word, index) => [word, index + 1]));
const tokenizedPhrases = new Map<string, string[]>();

export function normalizedEvidenceWord(value: string): string {
  return value.toLocaleLowerCase('en-US').replace(/[’]/gu, "'");
}

export function wordFrequencyRank(word: string): number | undefined {
  return wordRanks.get(normalizedEvidenceWord(word));
}

function phraseWords(phrase: string): string[] {
  const existing = tokenizedPhrases.get(phrase);
  if (existing) return existing;
  const words = tokenizeClozeText(phrase).map((token) => token.normalized);
  tokenizedPhrases.set(phrase, words);
  return words;
}

function hasAnyTag(tags: ReadonlySet<string>, options: ReadonlySet<string>): boolean {
  return [...tags].some((tag) => options.has(tag));
}

export function isFunctionWord(token: ClozeToken): boolean {
  return hasAnyTag(token.tags, FUNCTION_TAGS);
}

export function isInflectedToken(token: ClozeToken): boolean {
  return hasAnyTag(token.tags, INFLECTION_TAGS);
}

function wordIsCandidate(
  token: ReturnType<typeof tokenizeClozeText>[number],
  mode: RuleClozeOptions['mode'],
): boolean {
  if (isClozeTokenExcluded(token, true)) return false;
  const numeric = /^\p{N}+(?:[.,/]\p{N}+)*$/u.test(token.text);
  if (numeric) return true;
  if (token.tags.size === 0) return false;
  const content = hasAnyTag(token.tags, CONTENT_TAGS);
  const functionWord = hasAnyTag(token.tags, FUNCTION_TAGS);
  const inflection = hasAnyTag(token.tags, INFLECTION_TAGS);
  if (mode === 'vocabulary') return content && !functionWord;
  if (mode === 'listening_discrimination') return functionWord || inflection;
  return content || functionWord || inflection;
}

function tokenRange(
  source: string,
  tokens: ReturnType<typeof tokenizeClozeText>,
  start: number,
  count: number,
): TokenRangeCandidate | null {
  const first = tokens[start];
  const last = tokens[start + count - 1];
  if (!first || !last || first.sentenceIndex !== last.sentenceIndex) return null;
  const selected = tokens.slice(start, start + count);
  if (selected.length !== count || selected.some((token) => isClozeTokenExcluded(token, true))) {
    return null;
  }
  return {
    candidate: {
      startOffset: first.start,
      endOffset: last.end,
      answer: source.slice(first.start, last.end),
      hiddenWordCount: count,
      reason: 'rule',
    },
    startTokenIndex: start,
    endTokenIndex: start + count,
    sentenceIndex: first.sentenceIndex,
    normalizedWords: selected.map((token) => token.normalized),
  };
}

function phraseCandidates(
  source: string,
  tokens: ReturnType<typeof tokenizeClozeText>,
  phrases: readonly string[],
): TokenRangeCandidate[] {
  const candidates = new Map<string, TokenRangeCandidate>();
  for (const phrase of phrases) {
    const words = phraseWords(phrase);
    if (words.length < 2 || words.length > 4) continue;
    for (let start = 0; start <= tokens.length - words.length; start += 1) {
      if (!words.every((word, index) => tokens[start + index]?.normalized === word)) continue;
      const range = tokenRange(source, tokens, start, words.length);
      if (range)
        candidates.set(`${range.candidate.startOffset}:${range.candidate.endOffset}`, range);
    }
  }
  return [...candidates.values()];
}

export function collectEvidenceCandidates(
  source: string,
  tokens: ReturnType<typeof tokenizeClozeText>,
  options: RuleClozeOptions,
): TokenRangeCandidate[] {
  if (options.mode === 'manual') return [];
  const preferred = [...(options.preferredPhrases ?? []), ...(options.weakTerms ?? [])];
  const phrases = [...REDUCED_PHRASES, ...preferred].filter((phrase) => phrase.trim().length > 0);
  const avoided = new Set((options.avoidTerms ?? []).flatMap((term) => phraseWords(term)));
  const candidates = new Map<string, TokenRangeCandidate>();

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || !wordIsCandidate(token, options.mode) || avoided.has(token.normalized)) continue;
    const range = tokenRange(source, tokens, index, 1);
    if (range) candidates.set(`${range.candidate.startOffset}:${range.candidate.endOffset}`, range);
  }

  for (const range of phraseCandidates(source, tokens, phrases)) {
    if (range.normalizedWords.some((word) => avoided.has(word))) continue;
    candidates.set(`${range.candidate.startOffset}:${range.candidate.endOffset}`, range);
  }

  return [...candidates.values()].sort(
    (left, right) =>
      left.candidate.startOffset - right.candidate.startOffset ||
      right.candidate.hiddenWordCount - left.candidate.hiddenWordCount,
  );
}
