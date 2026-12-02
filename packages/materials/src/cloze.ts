import { z } from 'zod';
import nlp from 'compromise';
import type {
  ClozeCandidate,
  ClozeGenerationInput,
  ClozeGenerationResult,
  ClozeGeneratorPort,
  ClozeValidationResult,
  RejectedClozeCandidate,
  RuleClozeOptions,
} from './types.js';

const WORD_PATTERN =
  /(?:e\.g\.|i\.e\.|mrs?\.|ms\.|dr\.|prof\.|sr\.|jr\.|st\.|etc\.|vs\.|u\.s\.|u\.k\.)|(?:\p{L}\.){2,}|\p{N}+(?:[.,/]\p{N}+)*|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*(?:-[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*)*/giu;
const NUMERIC_TOKEN_PATTERN = /^\p{N}+(?:[.,/]\p{N}+)*$/u;
const SENTENCE_SEGMENTER = new Intl.Segmenter('en', { granularity: 'sentence' });
const STOP_WORDS = new Set(
  `a an the and or but if as at by for from in into of on to with without about above after again against all am are as at be because been before being below between both can could did do does doing down during each few further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now off once only other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through too under until up us very was we were what when where which while who whom why will would you your yours yourself yourselves`.split(
    /\s+/u,
  ),
);

export const ClozeCandidateSchema = z.object({
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  answer: z.string().min(1),
  hiddenWordCount: z.number().int().positive(),
  reason: z.enum(['rule', 'model', 'user']).default('model'),
  selection: z
    .object({
      model: z.string().min(1),
      pMiss: z.number().min(0).max(1),
      reasons: z.array(z.string().min(1)).max(3),
      features: z.record(z.string(), z.number().min(0).max(1)),
    })
    .strict()
    .optional(),
});

export interface ClozeToken {
  text: string;
  normalized: string;
  start: number;
  end: number;
  tags: Set<string>;
  sentenceIndex: number;
  speakerHeader: boolean;
}

interface CandidateChoice {
  candidate: ClozeCandidate;
  startTokenIndex: number;
  endTokenIndex: number;
  sentenceIndex: number;
  normalizedWords: string[];
  score: number;
  priority: boolean;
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
const EXCLUDED_TAGS = new Set([
  'ProperNoun',
  'Person',
  'Place',
  'Organization',
  'Date',
  'Value',
  'Address',
  'PhoneNumber',
  'Email',
  'Url',
  'Acronym',
  'Abbreviation',
]);
const BLOCK_LABEL_PART = /^\p{Lu}[\p{L}\p{M}'’.-]*(?:\s+\p{Lu}[\p{L}\p{M}'’.-]*){0,2}$/u;

function sentenceBoundaries(text: string): number[] {
  const boundaries = new Set<number>();
  for (const segment of SENTENCE_SEGMENTER.segment(text)) {
    boundaries.add(segment.index + segment.segment.length);
  }
  for (const lineBreak of text.matchAll(/[\r\n]+/gu)) {
    const start = lineBreak.index ?? 0;
    boundaries.add(start + lineBreak[0].length);
  }
  return [...boundaries].sort((left, right) => left - right);
}

function sentenceIndexAt(offset: number, boundaries: readonly number[]): number {
  let sentenceIndex = 0;
  for (const boundary of boundaries) {
    if (boundary > offset) break;
    sentenceIndex += 1;
  }
  return sentenceIndex;
}

function speakerHeaderRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  for (const line of text.matchAll(/[^\r\n]+/gu)) {
    const start = line.index ?? 0;
    const value = line[0].trim().replace(/[:：]$/u, '');
    const parts = value.split(/\s*[/|,–—]\s*/u);
    if (
      parts.length >= 2 &&
      parts.length <= 3 &&
      parts.every((part) => BLOCK_LABEL_PART.test(part.trim()))
    ) {
      ranges.push({ start, end: start + line[0].length });
    }
  }
  return ranges;
}

export function tokenizeClozeText(text: string): ClozeToken[] {
  const taggedRanges: Array<{ start: number; end: number; tags: string[] }> = [];
  try {
    const documents = nlp(text).json({ offset: true }) as unknown as Array<{
      terms?: Array<{ tags?: string[]; offset?: { start?: number; length?: number } }>;
    }>;
    for (const term of documents.flatMap((document) => document.terms ?? [])) {
      const start = term.offset?.start;
      const length = term.offset?.length;
      if (typeof start === 'number' && typeof length === 'number') {
        taggedRanges.push({ start, end: start + length, tags: term.tags ?? [] });
      }
    }
  } catch {
    // Missing language tags only lowers a candidate's priority; source ranges remain lexical.
  }
  const boundaries = sentenceBoundaries(text);
  const headerRanges = speakerHeaderRanges(text);
  return [...text.matchAll(WORD_PATTERN)].map((match) => {
    const value = match[0];
    const start = match.index ?? 0;
    const end = start + value.length;
    const tags = taggedRanges
      .filter((range) => range.start < end && start < range.end)
      .flatMap((range) => range.tags);
    return {
      text: value,
      normalized: value.toLocaleLowerCase('en-US').replace(/[’]/g, "'"),
      start,
      end,
      tags: new Set(tags),
      sentenceIndex: sentenceIndexAt(start, boundaries),
      speakerHeader: headerRanges.some((range) => range.start <= start && end <= range.end),
    };
  });
}

export function countClozeWords(text: string): number {
  return tokenizeClozeText(text).length;
}

export function isClozeTokenExcluded(token: ClozeToken, allowNumericValue = false): boolean {
  if (token.speakerHeader) return true;
  if (allowNumericValue && NUMERIC_TOKEN_PATTERN.test(token.text)) return false;
  return hasAnyTag(token, EXCLUDED_TAGS);
}

function normalizedPhraseTokens(value: string): string[] {
  return tokenizeClozeText(value).map((token) => token.normalized);
}

function hasAnyTag(token: ClozeToken, tags: Set<string>): boolean {
  return [...token.tags].some((tag) => tags.has(tag));
}

function isExcludedToken(token: ClozeToken): boolean {
  return /\p{N}/u.test(token.text) || isClozeTokenExcluded(token);
}

function makeChoice(
  source: string,
  tokens: ClozeToken[],
  startTokenIndex: number,
  endTokenIndex: number,
  score: number,
  priority = false,
): CandidateChoice | null {
  const selected = tokens.slice(startTokenIndex, endTokenIndex);
  const first = selected[0];
  const last = selected.at(-1);
  if (!first || !last || selected.some(isExcludedToken)) return null;
  if (selected.some((token) => token.sentenceIndex !== first.sentenceIndex)) return null;
  return {
    candidate: {
      startOffset: first.start,
      endOffset: last.end,
      answer: source.slice(first.start, last.end),
      hiddenWordCount: selected.length,
      reason: 'rule',
    },
    startTokenIndex,
    endTokenIndex,
    sentenceIndex: first.sentenceIndex,
    normalizedWords: selected.map((token) => token.normalized),
    score,
    priority,
  };
}

function phraseMatches(source: string, tokens: ClozeToken[], phrase: string): CandidateChoice[] {
  const target = normalizedPhraseTokens(phrase);
  if (target.length === 0) return [];
  const matches: CandidateChoice[] = [];
  for (let startIndex = 0; startIndex <= tokens.length - target.length; startIndex += 1) {
    let matchesPhrase = true;
    for (let offset = 0; offset < target.length; offset += 1) {
      if (tokens[startIndex + offset]?.normalized !== target[offset]) {
        matchesPhrase = false;
        break;
      }
    }
    if (!matchesPhrase) continue;
    const choice = makeChoice(source, tokens, startIndex, startIndex + target.length, 1_000, true);
    if (choice) matches.push(choice);
  }
  return matches;
}

function intersects(first: ClozeCandidate, second: ClozeCandidate): boolean {
  return first.startOffset < second.endOffset && second.startOffset < first.endOffset;
}

function weaveByPosition(
  choices: CandidateChoice[],
  tokenCount: number,
  targetHiddenWords: number,
): CandidateChoice[] {
  const bucketCount = Math.min(8, Math.max(1, Math.ceil(targetHiddenWords / 2)));
  const buckets = Array.from({ length: bucketCount }, () => [] as CandidateChoice[]);
  const ranked = [...choices].sort(
    (left, right) =>
      right.score - left.score ||
      right.candidate.hiddenWordCount - left.candidate.hiddenWordCount ||
      left.startTokenIndex - right.startTokenIndex,
  );
  for (const choice of ranked) {
    const bucketIndex = Math.min(
      bucketCount - 1,
      Math.floor((choice.startTokenIndex * bucketCount) / Math.max(1, tokenCount)),
    );
    buckets[bucketIndex]?.push(choice);
  }
  const woven: CandidateChoice[] = [];
  for (let round = 0; buckets.some((bucket) => round < bucket.length); round += 1) {
    for (const bucket of buckets) {
      const choice = bucket[round];
      if (choice) woven.push(choice);
    }
  }
  return woven;
}

export function generateRuleClozes(text: string, options: RuleClozeOptions = {}): ClozeCandidate[] {
  const mode = options.mode ?? 'comprehensive';
  if (mode === 'manual') return [];
  const ratio = options.targetHiddenWordRatio ?? 0.2;
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    throw new RangeError('targetHiddenWordRatio must be between 0 and 1.');
  }
  const maxBlanks = options.maxBlanks ?? Number.POSITIVE_INFINITY;
  if (
    !(maxBlanks > 0) ||
    (!Number.isInteger(maxBlanks) && maxBlanks !== Number.POSITIVE_INFINITY)
  ) {
    throw new RangeError('maxBlanks must be a positive integer.');
  }
  const tokens = tokenizeClozeText(text);
  if (tokens.length === 0) return [];
  const targetHiddenWords = Math.ceil(tokens.length * ratio);
  if (targetHiddenWords === 0) return [];
  const preferred = [...(options.preferredPhrases ?? []), ...(options.weakTerms ?? [])].filter(
    (value) => value.trim().length > 0,
  );
  const avoided = new Set((options.avoidTerms ?? []).flatMap(normalizedPhraseTokens));
  const candidates = new Map<string, CandidateChoice>();
  const add = (choice: CandidateChoice | null) => {
    if (!choice || choice.normalizedWords.some((word) => avoided.has(word))) return;
    const key = `${choice.candidate.startOffset}:${choice.candidate.endOffset}`;
    const current = candidates.get(key);
    if (!current || choice.score > current.score) candidates.set(key, choice);
  };

  for (const phrase of preferred) {
    for (const choice of phraseMatches(text, tokens, phrase)) add(choice);
  }

  const phrasalTokens = new Set<number>();
  for (let index = 0; index < tokens.length; index += 1) {
    const verb = tokens[index];
    const particle = tokens[index + 1];
    if (
      !verb ||
      !particle ||
      !verb.tags.has('PhrasalVerb') ||
      !particle.tags.has('Particle') ||
      verb.sentenceIndex !== particle.sentenceIndex
    )
      continue;
    phrasalTokens.add(index);
    phrasalTokens.add(index + 1);
    add(makeChoice(text, tokens, index, index + 2, 140));
  }

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || phrasalTokens.has(index) || isExcludedToken(token)) continue;
    const hasContentTag = hasAnyTag(token, CONTENT_TAGS);
    const hasFunctionTag = hasAnyTag(token, FUNCTION_TAGS) || STOP_WORDS.has(token.normalized);
    const hasInflectionTag = hasAnyTag(token, INFLECTION_TAGS);
    if (token.tags.size === 0) continue;
    if (token.text.length === 1 && !(mode === 'listening_discrimination' && hasFunctionTag))
      continue;
    if (mode === 'vocabulary' && (!hasContentTag || hasFunctionTag)) continue;
    if (mode === 'listening_discrimination' && !hasFunctionTag && !hasInflectionTag) continue;
    if (mode === 'comprehensive' && !hasContentTag && !hasFunctionTag && !hasInflectionTag)
      continue;

    const score =
      mode === 'vocabulary'
        ? hasContentTag
          ? 100
          : 0
        : mode === 'listening_discrimination'
          ? hasInflectionTag
            ? 105
            : hasFunctionTag
              ? 90
              : 0
          : hasInflectionTag
            ? 100
            : hasContentTag
              ? 85
              : hasFunctionTag
                ? 65
                : 0;
    add(makeChoice(text, tokens, index, index + 1, score));
  }

  const ranked = [...candidates.values()];
  const ordered = [
    ...weaveByPosition(
      ranked.filter((choice) => choice.priority),
      tokens.length,
      targetHiddenWords,
    ),
    ...weaveByPosition(
      ranked.filter((choice) => !choice.priority),
      tokens.length,
      targetHiddenWords,
    ),
  ];
  const chosen: ClozeCandidate[] = [];
  const chosenChoices: CandidateChoice[] = [];
  const chosenWords = new Set<string>();
  const sentenceLengths = new Map<number, number>();
  for (const token of tokens) {
    sentenceLengths.set(token.sentenceIndex, (sentenceLengths.get(token.sentenceIndex) ?? 0) + 1);
  }
  const sentenceUse = new Map<number, number>();
  let hiddenWords = 0;
  for (const choice of ordered) {
    const { candidate } = choice;
    if (chosen.length >= maxBlanks || hiddenWords >= targetHiddenWords) break;
    if (chosen.some((existing) => intersects(existing, candidate))) continue;
    if (choice.normalizedWords.some((word) => chosenWords.has(word))) continue;
    const sentenceLimit = Math.max(
      1,
      Math.ceil((sentenceLengths.get(choice.sentenceIndex) ?? 1) / 5),
    );
    if ((sentenceUse.get(choice.sentenceIndex) ?? 0) >= sentenceLimit) continue;
    const tooClose = chosenChoices.some((existing) => {
      if (existing.sentenceIndex !== choice.sentenceIndex) return false;
      const left = choice.startTokenIndex < existing.startTokenIndex ? choice : existing;
      const right = left === choice ? existing : choice;
      return right.startTokenIndex <= left.endTokenIndex;
    });
    if (tooClose) continue;
    const nextHiddenWords = hiddenWords + candidate.hiddenWordCount;
    const oneWordRoundUp = hiddenWords === 0 && candidate.hiddenWordCount === targetHiddenWords + 1;
    if (nextHiddenWords > targetHiddenWords && !oneWordRoundUp) continue;
    chosen.push(candidate);
    chosenChoices.push(choice);
    for (const word of choice.normalizedWords) chosenWords.add(word);
    sentenceUse.set(choice.sentenceIndex, (sentenceUse.get(choice.sentenceIndex) ?? 0) + 1);
    hiddenWords = nextHiddenWords;
  }
  return chosen.sort((left, right) => left.startOffset - right.startOffset);
}

function wordChoiceScore(token: ClozeToken, mode: RuleClozeOptions['mode']): number {
  if (isExcludedToken(token) || token.tags.size === 0) return 0;
  const hasContentTag = hasAnyTag(token, CONTENT_TAGS);
  const hasFunctionTag = hasAnyTag(token, FUNCTION_TAGS) || STOP_WORDS.has(token.normalized);
  const hasInflectionTag = hasAnyTag(token, INFLECTION_TAGS);
  if (token.text.length === 1 && !(mode === 'listening_discrimination' && hasFunctionTag)) return 0;
  if (mode === 'vocabulary' && (!hasContentTag || hasFunctionTag)) return 0;
  if (mode === 'listening_discrimination' && !hasFunctionTag && !hasInflectionTag) return 0;
  if (mode === 'comprehensive' && !hasContentTag && !hasFunctionTag && !hasInflectionTag) return 0;
  return mode === 'vocabulary'
    ? 100
    : mode === 'listening_discrimination'
      ? hasInflectionTag
        ? 105
        : 90
      : hasInflectionTag
        ? 100
        : hasContentTag
          ? 85
          : 65;
}

function tokenRangeForCandidate(
  tokens: readonly ClozeToken[],
  candidate: ClozeCandidate,
): { start: number; end: number } | null {
  const start = tokens.findIndex((token) => token.start === candidate.startOffset);
  if (start < 0) return null;
  let end = start;
  while (end < tokens.length && tokens[end]!.end <= candidate.endOffset) end += 1;
  if (
    end === start ||
    tokens[end - 1]?.end !== candidate.endOffset ||
    end - start !== candidate.hiddenWordCount
  )
    return null;
  return { start, end };
}

function choiceFromCandidate(
  source: string,
  tokens: ClozeToken[],
  candidate: ClozeCandidate,
  score: number,
  priority = false,
): CandidateChoice | null {
  if (source.slice(candidate.startOffset, candidate.endOffset) !== candidate.answer) return null;
  const range = tokenRangeForCandidate(tokens, candidate);
  if (!range) return null;
  const choice = makeChoice(source, tokens, range.start, range.end, score, priority);
  return choice ? { ...choice, candidate } : null;
}

function reasonPriority(reason: ClozeCandidate['reason']): number {
  return reason === 'user' ? 3 : reason === 'model' ? 2 : 1;
}

function addBestChoice(
  choices: Map<string, CandidateChoice>,
  choice: CandidateChoice | null,
): void {
  if (!choice) return;
  const key = `${choice.candidate.startOffset}:${choice.candidate.endOffset}`;
  const current = choices.get(key);
  if (
    !current ||
    Number(choice.priority) > Number(current.priority) ||
    (choice.priority === current.priority && choice.score > current.score) ||
    (choice.priority === current.priority &&
      choice.score === current.score &&
      reasonPriority(choice.candidate.reason) > reasonPriority(current.candidate.reason))
  ) {
    choices.set(key, choice);
  }
}

function orderedSelectionChoices(
  choices: readonly CandidateChoice[],
  tokenCount: number,
  targetHiddenWords: number,
): CandidateChoice[] {
  return [
    ...weaveByPosition(
      choices.filter((choice) => choice.priority),
      tokenCount,
      targetHiddenWords,
    ),
    ...weaveByPosition(
      choices.filter((choice) => !choice.priority),
      tokenCount,
      targetHiddenWords,
    ),
  ];
}

function isRecognizedPhrasalVerb(choice: CandidateChoice, tokens: readonly ClozeToken[]): boolean {
  if (choice.endTokenIndex - choice.startTokenIndex !== 2) return false;
  const verb = tokens[choice.startTokenIndex];
  const particle = tokens[choice.startTokenIndex + 1];
  return Boolean(
    verb?.tags.has('PhrasalVerb') &&
    particle?.tags.has('Particle') &&
    verb.sentenceIndex === particle.sentenceIndex,
  );
}

function choiceIsExplicitPhrase(
  choice: CandidateChoice,
  explicitPhrases: readonly string[][],
): boolean {
  return explicitPhrases.some(
    (phrase) =>
      phrase.length === choice.normalizedWords.length &&
      phrase.every((word, index) => word === choice.normalizedWords[index]),
  );
}

function choicesAreTooClose(first: CandidateChoice, second: CandidateChoice): boolean {
  const left = first.startTokenIndex <= second.startTokenIndex ? first : second;
  const right = left === first ? second : first;
  return right.startTokenIndex <= left.endTokenIndex;
}

function selectedHiddenWordCount(choices: readonly CandidateChoice[]): number {
  return choices.reduce((count, choice) => count + choice.candidate.hiddenWordCount, 0);
}

function sentenceUsage(choices: readonly CandidateChoice[], sentenceIndex: number): number {
  return choices.filter((choice) => choice.sentenceIndex === sentenceIndex).length;
}

function canAddSelectionChoice(
  choice: CandidateChoice,
  selected: readonly CandidateChoice[],
  sentenceLengths: ReadonlyMap<number, number>,
  targetHiddenWords: number,
  maxBlanks: number,
): boolean {
  if (selected.length >= maxBlanks) return false;
  if (selectedHiddenWordCount(selected) + choice.candidate.hiddenWordCount > targetHiddenWords)
    return false;
  if (choice.candidate.hiddenWordCount >= (sentenceLengths.get(choice.sentenceIndex) ?? 1))
    return false;
  const sentenceLimit = Math.max(
    1,
    Math.ceil((sentenceLengths.get(choice.sentenceIndex) ?? 1) / 5),
  );
  if (sentenceUsage(selected, choice.sentenceIndex) >= sentenceLimit) return false;
  const selectedWords = new Set(selected.flatMap((item) => item.normalizedWords));
  if (choice.normalizedWords.some((word) => selectedWords.has(word))) return false;
  return !selected.some((item) => choicesAreTooClose(item, choice));
}

function validatedMaxBlanks(value: number | undefined): number {
  const maxBlanks = value ?? Number.POSITIVE_INFINITY;
  if (
    !(maxBlanks > 0) ||
    (!Number.isInteger(maxBlanks) && maxBlanks !== Number.POSITIVE_INFINITY)
  ) {
    throw new RangeError('maxBlanks must be a positive integer.');
  }
  return maxBlanks;
}

interface ClozeSelectionContext {
  text: string;
  options: RuleClozeOptions;
  mode: NonNullable<RuleClozeOptions['mode']>;
  tokens: ClozeToken[];
  targetHiddenWords: number;
  blankLimit: number;
  sentenceLengths: Map<number, number>;
  preferredWords: Set<string>;
  preferredPhrases: string[][];
  avoided: Set<string>;
  wordChoices: Map<string, CandidateChoice>;
  phraseChoices: Map<string, CandidateChoice>;
}

function createClozeSelectionContext(
  text: string,
  options: RuleClozeOptions,
  mode: NonNullable<RuleClozeOptions['mode']>,
  ratio: number,
  maxBlanks: number,
): ClozeSelectionContext | null {
  const tokens = tokenizeClozeText(text);
  if (tokens.length === 0) return null;
  const targetHiddenWords = Math.ceil(tokens.length * ratio);
  if (targetHiddenWords === 0) return null;
  const sentenceLengths = new Map<number, number>();
  for (const token of tokens)
    sentenceLengths.set(token.sentenceIndex, (sentenceLengths.get(token.sentenceIndex) ?? 0) + 1);
  const preferred = [...(options.preferredPhrases ?? []), ...(options.weakTerms ?? [])].filter(
    (value) => value.trim().length > 0,
  );
  return {
    text,
    options,
    mode,
    tokens,
    targetHiddenWords,
    blankLimit: Math.min(maxBlanks, targetHiddenWords),
    sentenceLengths,
    preferredWords: new Set(
      preferred.flatMap((phrase) => {
        const phraseTokens = normalizedPhraseTokens(phrase);
        return phraseTokens.length === 1 ? phraseTokens : [];
      }),
    ),
    preferredPhrases: preferred
      .map(normalizedPhraseTokens)
      .filter((phrase) => phrase.length > 1 && phrase.length <= 3),
    avoided: new Set((options.avoidTerms ?? []).flatMap(normalizedPhraseTokens)),
    wordChoices: new Map(),
    phraseChoices: new Map(),
  };
}

function addWordChoice(
  context: ClozeSelectionContext,
  tokenIndex: number,
  reason: ClozeCandidate['reason'],
  modelDerived = false,
): void {
  const token = context.tokens[tokenIndex];
  if (!token || context.avoided.has(token.normalized)) return;
  const isPreferred = context.preferredWords.has(token.normalized);
  const baseScore = wordChoiceScore(token, context.mode);
  if (!isPreferred && baseScore <= 0) return;
  const score = isPreferred ? 1_000 : baseScore + (modelDerived ? 10 : 0);
  if (score <= 0) return;
  const candidate: ClozeCandidate = {
    startOffset: token.start,
    endOffset: token.end,
    answer: context.text.slice(token.start, token.end),
    hiddenWordCount: 1,
    reason,
  };
  addBestChoice(
    context.wordChoices,
    choiceFromCandidate(context.text, context.tokens, candidate, score, isPreferred),
  );
}

function addPhraseChoice(context: ClozeSelectionContext, choice: CandidateChoice | null): void {
  if (
    !choice ||
    choice.candidate.hiddenWordCount < 2 ||
    choice.candidate.hiddenWordCount > 3 ||
    choice.normalizedWords.some((word) => context.avoided.has(word))
  )
    return;
  const isPreferred = choiceIsExplicitPhrase(choice, context.preferredPhrases);
  if (!isPreferred && !isRecognizedPhrasalVerb(choice, context.tokens)) return;
  addBestChoice(context.phraseChoices, {
    ...choice,
    score: isPreferred ? 1_000 : 140,
    priority: isPreferred,
  });
}

function collectCandidateChoices(
  context: ClozeSelectionContext,
  candidates: readonly ClozeCandidate[],
): void {
  const preferred = [
    ...(context.options.preferredPhrases ?? []),
    ...(context.options.weakTerms ?? []),
  ].filter((value) => value.trim().length > 0);
  for (const phrase of preferred)
    for (const choice of phraseMatches(context.text, context.tokens, phrase))
      addPhraseChoice(context, choice);
  for (let index = 0; index < context.tokens.length - 1; index += 1) {
    const verb = context.tokens[index];
    const particle = context.tokens[index + 1];
    if (
      verb?.tags.has('PhrasalVerb') &&
      particle?.tags.has('Particle') &&
      verb.sentenceIndex === particle.sentenceIndex
    )
      addPhraseChoice(context, makeChoice(context.text, context.tokens, index, index + 2, 140));
  }
  for (const candidate of candidates) {
    const range = tokenRangeForCandidate(context.tokens, candidate);
    if (
      !range ||
      context.text.slice(candidate.startOffset, candidate.endOffset) !== candidate.answer
    )
      continue;
    const selected = context.tokens.slice(range.start, range.end);
    const sentenceIndex = selected[0]?.sentenceIndex;
    if (selected.some((token) => token.sentenceIndex !== sentenceIndex)) continue;
    const choice = choiceFromCandidate(context.text, context.tokens, candidate, 0);
    if (range.end - range.start === 1) {
      addWordChoice(context, range.start, candidate.reason);
      continue;
    }
    for (let index = range.start; index < range.end; index += 1)
      addWordChoice(context, index, 'rule', candidate.reason === 'model');
    addPhraseChoice(context, choice);
  }
  for (let index = 0; index < context.tokens.length; index += 1)
    if (context.preferredWords.has(context.tokens[index]!.normalized))
      addWordChoice(context, index, 'rule');
}

function addFallbackWordChoices(context: ClozeSelectionContext): void {
  const fallback = generateRuleClozes(context.text, {
    ...context.options,
    targetHiddenWordRatio: 1,
    maxBlanks: Number.POSITIVE_INFINITY,
  });
  for (const candidate of fallback) {
    const range = tokenRangeForCandidate(context.tokens, candidate);
    if (!range) continue;
    for (let index = range.start; index < range.end; index += 1)
      addWordChoice(context, index, 'rule');
  }
}

function chooseClozeCandidates(context: ClozeSelectionContext): ClozeCandidate[] {
  const canReservePhrase = [...context.phraseChoices.values()].some(
    (choice) =>
      context.blankLimit >= 4 && choice.candidate.hiddenWordCount + 3 <= context.targetHiddenWords,
  );
  const wordGoal = canReservePhrase ? Math.floor((context.blankLimit * 3) / 4) : context.blankLimit;
  const orderedWords = () =>
    orderedSelectionChoices(
      [...context.wordChoices.values()],
      context.tokens.length,
      context.targetHiddenWords,
    );
  let selected: CandidateChoice[] = [];
  for (const choice of orderedWords()) {
    if (selected.length >= wordGoal) break;
    if (
      canAddSelectionChoice(
        choice,
        selected,
        context.sentenceLengths,
        context.targetHiddenWords,
        context.blankLimit,
      )
    )
      selected.push(choice);
  }
  if (selected.length < wordGoal) addFallbackWordChoices(context);

  selected = [];
  for (const choice of orderedWords()) {
    if (selected.length >= wordGoal) break;
    if (
      canAddSelectionChoice(
        choice,
        selected,
        context.sentenceLengths,
        context.targetHiddenWords,
        context.blankLimit,
      )
    )
      selected.push(choice);
  }
  const phraseOrder = orderedSelectionChoices(
    [...context.phraseChoices.values()],
    context.tokens.length,
    context.targetHiddenWords,
  );
  for (const choice of phraseOrder) {
    const conflicts = selected.filter((item) => choicesAreTooClose(item, choice));
    if (conflicts.some((item) => item.candidate.hiddenWordCount > 1)) continue;
    const remaining = selected.filter((item) => !conflicts.includes(item));
    if (
      !canAddSelectionChoice(
        choice,
        remaining,
        context.sentenceLengths,
        context.targetHiddenWords,
        context.blankLimit,
      )
    )
      continue;
    const next = [...remaining, choice];
    const phraseCount = next.filter((item) => item.candidate.hiddenWordCount > 1).length;
    if (phraseCount > Math.floor(next.length / 4)) continue;
    selected = next;
  }
  for (const choice of orderedWords()) {
    if (selected.length >= context.blankLimit) break;
    if (
      canAddSelectionChoice(
        choice,
        selected,
        context.sentenceLengths,
        context.targetHiddenWords,
        context.blankLimit,
      )
    )
      selected.push(choice);
  }
  return selected
    .sort((left, right) => left.startTokenIndex - right.startTokenIndex)
    .map((choice) => choice.candidate);
}

/** Rebalances candidates toward word blanks while reserving at most a small phrase share. */
export function selectClozeCandidates(
  text: string,
  candidates: readonly ClozeCandidate[],
  options: RuleClozeOptions = {},
): ClozeCandidate[] {
  const mode = options.mode ?? 'comprehensive';
  if (mode === 'manual' || candidates.length === 0) return [];
  const ratio = options.targetHiddenWordRatio ?? 0.2;
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    throw new RangeError('targetHiddenWordRatio must be between 0 and 1.');
  }
  if (ratio === 0) return [];
  const maxBlanks = validatedMaxBlanks(options.maxBlanks);
  const context = createClozeSelectionContext(text, options, mode, ratio, maxBlanks);
  if (!context) return [];
  collectCandidateChoices(context, candidates);
  return chooseClozeCandidates(context);
}

export class RuleClozeGenerator implements ClozeGeneratorPort {
  async generate(input: ClozeGenerationInput): Promise<ClozeGenerationResult> {
    return {
      candidates: generateRuleClozes(input.text, input.options),
      generator: 'public-rules-v2',
    };
  }
}

function parseCandidateArray(input: unknown): unknown[] {
  if (Array.isArray(input)) return input;
  if (typeof input === 'object' && input !== null && 'candidates' in input) {
    const candidates = (input as { candidates?: unknown }).candidates;
    return Array.isArray(candidates) ? candidates : [];
  }
  return [];
}

export function validateClozeCandidates(sourceText: string, input: unknown): ClozeValidationResult {
  const accepted: ClozeCandidate[] = [];
  const rejected: RejectedClozeCandidate[] = [];
  if (
    !Array.isArray(input) &&
    !(
      typeof input === 'object' &&
      input !== null &&
      'candidates' in input &&
      Array.isArray((input as { candidates?: unknown }).candidates)
    )
  ) {
    return { accepted, rejected: [{ candidate: input, reason: 'invalid_shape' }] };
  }
  const sorted = parseCandidateArray(input)
    .map((candidate) => {
      const parsed = ClozeCandidateSchema.safeParse(candidate);
      return { candidate, parsed };
    })
    .sort((left, right) => {
      const leftStart = left.parsed.success
        ? left.parsed.data.startOffset
        : Number.MAX_SAFE_INTEGER;
      const rightStart = right.parsed.success
        ? right.parsed.data.startOffset
        : Number.MAX_SAFE_INTEGER;
      return leftStart - rightStart;
    });
  const sourceTokens = tokenizeClozeText(sourceText);

  for (const { candidate, parsed } of sorted) {
    if (!parsed.success) {
      rejected.push({ candidate, reason: 'invalid_shape' });
      continue;
    }
    const value = parsed.data;
    if (value.endOffset <= value.startOffset || value.endOffset > sourceText.length) {
      rejected.push({ candidate, reason: 'invalid_range' });
      continue;
    }
    if (sourceText.slice(value.startOffset, value.endOffset) !== value.answer) {
      rejected.push({ candidate, reason: 'answer_mismatch' });
      continue;
    }
    if (accepted.some((existing) => intersects(existing, value))) {
      rejected.push({ candidate, reason: 'overlap' });
      continue;
    }
    const selectedTokens = sourceTokens.filter(
      (token) => token.start >= value.startOffset && token.end <= value.endOffset,
    );
    const firstToken = selectedTokens[0];
    const lastToken = selectedTokens.at(-1);
    if (
      !firstToken ||
      !lastToken ||
      firstToken.start !== value.startOffset ||
      lastToken.end !== value.endOffset ||
      selectedTokens.some((token) => token.sentenceIndex !== firstToken.sentenceIndex)
    ) {
      rejected.push({ candidate, reason: 'invalid_range' });
      continue;
    }
    if (selectedTokens.length !== value.hiddenWordCount) {
      rejected.push({ candidate, reason: 'invalid_shape' });
      continue;
    }
    accepted.push(value);
  }
  return { accepted, rejected };
}

export const ClozeJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates'],
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['startOffset', 'endOffset', 'answer', 'hiddenWordCount'],
        properties: {
          startOffset: { type: 'integer', minimum: 0 },
          endOffset: { type: 'integer', minimum: 1 },
          answer: { type: 'string', minLength: 1 },
          hiddenWordCount: { type: 'integer', minimum: 1 },
        },
      },
    },
  },
} as const;
