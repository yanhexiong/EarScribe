import { tokenizeClozeText, type ClozeToken } from '../cloze.js';
import type { AlignedWord, ClozeCandidate } from '../types.js';
import { HOMOPHONE_PAIRS } from './tables/homophones.js';
import { MINIMAL_PAIRS } from './tables/minimal-pairs.js';
import { NEGATIVE_FORMS } from './tables/negative-forms.js';
import { WEAK_WORDS } from './tables/weak-words.js';
import { EVIDENCE_REASON_THRESHOLDS } from './reasons.js';
import type { EvidenceFeatureInput, EvidenceFeatures, EvidenceHistoryInput } from './types.js';
import { evidenceFeatureDifficulty } from './types.js';
import {
  isFunctionWord,
  isInflectedToken,
  normalizedEvidenceWord,
  wordFrequencyRank,
} from './candidates.js';

export interface FeatureContext {
  tokens: ReturnType<typeof tokenizeClozeText>;
  tokenIndexesByStart: ReadonlyMap<number, number>;
  aligned: ReadonlyMap<number, TimedAlignedWord>;
  confidenceAligned: ReadonlyMap<number, TimedAlignedWord>;
  sentenceSyllableRates: ReadonlyMap<number, number>;
  medianSyllableRate: number;
  expectedDurationMsByTokenIndex: ReadonlyMap<number, number>;
  durationUsesGroupMedianByTokenIndex: ReadonlySet<number>;
  durationRatioByTokenIndex: ReadonlyMap<number, number>;
  fastTokenIndexes: ReadonlySet<number>;
  medianConfidence: number | null;
  lowConfidenceTokenIndexes: ReadonlySet<number>;
  alignmentValid: boolean;
}

export interface EvidenceReasonEvidence {
  isReadFast: boolean;
  isUnclear: boolean;
}

type HistoryLookup = EvidenceHistoryInput['history'];

interface TimedAlignedWord extends AlignedWord {
  timeStartMs: number;
  timeEndMs: number;
}

interface DurationReferenceContext {
  expectedDurationMsByTokenIndex: ReadonlyMap<number, number>;
  durationUsesGroupMedianByTokenIndex: ReadonlySet<number>;
  durationRatioByTokenIndex: ReadonlyMap<number, number>;
  fastTokenIndexes: ReadonlySet<number>;
}

export const TIMED_WORD_CONFIDENCE_FLOOR = 0.5;

const VOWEL_GROUPS = /[aeiouy]+/giu;
const HOMOPHONE_WORDS = new Set<string>(HOMOPHONE_PAIRS.flatMap((pair) => pair));
const MINIMAL_PAIR_WORDS = new Set<string>(MINIMAL_PAIRS.flatMap((pair) => pair));
const MIN_DURATION_GROUP_WORDS = 20;

function clamp(value: number, low = 0, high = 1): number {
  return Math.max(low, Math.min(high, value));
}

export function countEvidenceSyllables(word: string): number {
  const value = normalizedEvidenceWord(word).replace(/[^\p{L}]/gu, '');
  if (!value) return 1;
  const groups = value.match(VOWEL_GROUPS)?.length ?? 0;
  const silentE = value.length > 3 && /[^aeiouy]e$/u.test(value) ? 1 : 0;
  const finalLe = value.length > 3 && /[^aeiou]le$/u.test(value) ? 1 : 0;
  return Math.max(1, groups - silentE + finalLe);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function syllableGroup(count: number): 1 | 2 | 3 {
  return count <= 1 ? 1 : count === 2 ? 2 : 3;
}

function durationGroupKey(token: ClozeToken): string {
  return `${syllableGroup(countEvidenceSyllables(token.text))}:${isFunctionWord(token) ? 'function' : 'content'}`;
}

function lowestQuantileIndexes<T extends { index: number; value: number }>(
  rows: readonly T[],
  fraction: number,
): ReadonlySet<number> {
  const count = rows.length === 0 ? 0 : Math.ceil(rows.length * fraction);
  return new Set(
    [...rows]
      .sort((left, right) => left.value - right.value || left.index - right.index)
      .slice(0, count)
      .map((row) => row.index),
  );
}

function validAlignedWord(word: AlignedWord): word is TimedAlignedWord {
  return (
    (word.status === 'aligned' || word.status === 'needs_review') &&
    Number.isFinite(word.timeStartMs) &&
    Number.isFinite(word.timeEndMs) &&
    word.timeStartMs !== null &&
    word.timeEndMs !== null &&
    word.timeStartMs >= 0 &&
    word.timeEndMs > word.timeStartMs &&
    word.timeEndMs - word.timeStartMs >= 30 &&
    word.timeEndMs - word.timeStartMs <= 2000 &&
    (word.confidence === null ||
      (Number.isFinite(word.confidence) && word.confidence >= 0 && word.confidence <= 1))
  );
}

function hasTimedEvidence(word: TimedAlignedWord): boolean {
  return word.confidence === null || word.confidence >= TIMED_WORD_CONFIDENCE_FLOOR;
}

function createContext(
  tokens: ReturnType<typeof tokenizeClozeText>,
  alignedWords: readonly AlignedWord[] | undefined,
  alignmentValid: boolean,
): FeatureContext {
  if (!alignmentValid || !alignedWords) {
    return {
      tokens,
      tokenIndexesByStart: new Map(tokens.map((token, index) => [token.start, index])),
      aligned: new Map(),
      confidenceAligned: new Map(),
      sentenceSyllableRates: new Map(),
      medianSyllableRate: 0,
      ...createDurationReferenceContext(tokens, new Map()),
      medianConfidence: null,
      lowConfidenceTokenIndexes: new Set(),
      alignmentValid: false,
    };
  }

  const confidenceWordsByRange = new Map<string, TimedAlignedWord>();
  const timedWordsByRange = new Map<string, TimedAlignedWord>();
  const sortedWords = [...alignedWords].sort(
    (left, right) => left.sourceStartOffset - right.sourceStartOffset,
  );
  let previousTimedWord: TimedAlignedWord | undefined;
  for (const word of sortedWords) {
    if (!validAlignedWord(word)) continue;
    const normalizedWord = normalizedEvidenceWord(word.text);
    const key = `${word.sourceStartOffset}:${word.sourceEndOffset}:${normalizedWord}`;
    confidenceWordsByRange.set(key, word);
    if (!hasTimedEvidence(word)) continue;
    if (
      previousTimedWord &&
      (word.timeStartMs < previousTimedWord.timeStartMs ||
        word.timeEndMs < previousTimedWord.timeEndMs)
    )
      continue;
    previousTimedWord = word;
    timedWordsByRange.set(key, word);
  }

  const aligned = new Map<number, TimedAlignedWord>();
  const confidenceAligned = new Map<number, TimedAlignedWord>();
  const sentenceStats = new Map<number, { syllables: number; startMs: number; endMs: number }>();
  tokens.forEach((token, index) => {
    const key = `${token.start}:${token.end}:${token.normalized}`;
    const confidenceWord = confidenceWordsByRange.get(key);
    if (confidenceWord) confidenceAligned.set(index, confidenceWord);
    const word = timedWordsByRange.get(key);
    if (!word) return;
    aligned.set(index, word);
    const stat = sentenceStats.get(token.sentenceIndex) ?? {
      syllables: 0,
      startMs: word.timeStartMs,
      endMs: word.timeEndMs,
    };
    stat.syllables += countEvidenceSyllables(token.text);
    stat.startMs = Math.min(stat.startMs, word.timeStartMs);
    stat.endMs = Math.max(stat.endMs, word.timeEndMs);
    sentenceStats.set(token.sentenceIndex, stat);
  });

  const sentenceSyllableRates = new Map<number, number>();
  for (const [sentence, stat] of sentenceStats) {
    const sentenceSpanMs = stat.endMs - stat.startMs;
    if (sentenceSpanMs > 0)
      sentenceSyllableRates.set(sentence, stat.syllables / (sentenceSpanMs / 1000));
  }
  const durationReferences = createDurationReferenceContext(tokens, aligned);
  const confidenceValues = [...confidenceAligned.entries()].flatMap(([index, word]) =>
    word.confidence === null ? [] : [{ index, value: word.confidence }],
  );
  return {
    tokens,
    tokenIndexesByStart: new Map(tokens.map((token, index) => [token.start, index])),
    aligned,
    confidenceAligned,
    sentenceSyllableRates,
    medianSyllableRate: median([...sentenceSyllableRates.values()]),
    ...durationReferences,
    medianConfidence:
      confidenceValues.length > 0 ? median(confidenceValues.map((row) => row.value)) : null,
    lowConfidenceTokenIndexes: lowestQuantileIndexes(
      confidenceValues,
      EVIDENCE_REASON_THRESHOLDS.unclearMaterialPercentile,
    ),
    alignmentValid: true,
  };
}

function createDurationReferenceContext(
  tokens: ReturnType<typeof tokenizeClozeText>,
  aligned: ReadonlyMap<number, TimedAlignedWord>,
): DurationReferenceContext {
  const durationRows = [...aligned.entries()].flatMap(([index, word]) => {
    const token = tokens[index];
    if (!token) return [];
    const syllables = countEvidenceSyllables(token.text);
    return [
      {
        index,
        syllables,
        group: durationGroupKey(token),
        durationMs: word.timeEndMs - word.timeStartMs,
      },
    ];
  });
  const durationsByGroup = new Map<string, number[]>();
  const millisecondsPerSyllable: number[] = [];
  for (const row of durationRows) {
    const groupDurations = durationsByGroup.get(row.group);
    if (groupDurations) groupDurations.push(row.durationMs);
    else durationsByGroup.set(row.group, [row.durationMs]);
    millisecondsPerSyllable.push(row.durationMs / row.syllables);
  }
  const medianPerSyllableMs = median(millisecondsPerSyllable);
  const groupMedianDurationMs = new Map<string, number>();
  for (const [group, durations] of durationsByGroup)
    if (durations.length >= MIN_DURATION_GROUP_WORDS)
      groupMedianDurationMs.set(group, median(durations));

  const expectedDurationMsByTokenIndex = new Map<number, number>();
  const durationUsesGroupMedianByTokenIndex = new Set<number>();
  const durationRatioByTokenIndex = new Map<number, number>();
  const ratiosByGroup = new Map<string, Array<{ index: number; value: number }>>();
  for (const row of durationRows) {
    const groupMedian = groupMedianDurationMs.get(row.group);
    const expected = groupMedian ?? medianPerSyllableMs * row.syllables;
    if (expected <= 0) continue;
    expectedDurationMsByTokenIndex.set(row.index, expected);
    if (groupMedian !== undefined) durationUsesGroupMedianByTokenIndex.add(row.index);
    const ratio = row.durationMs / expected;
    durationRatioByTokenIndex.set(row.index, ratio);
    const groupRatios = ratiosByGroup.get(row.group);
    if (groupRatios) groupRatios.push({ index: row.index, value: ratio });
    else ratiosByGroup.set(row.group, [{ index: row.index, value: ratio }]);
  }
  const fastTokenIndexes = new Set<number>();
  for (const ratios of ratiosByGroup.values())
    for (const index of lowestQuantileIndexes(
      ratios,
      EVIDENCE_REASON_THRESHOLDS.fastGroupPercentile,
    ))
      fastTokenIndexes.add(index);

  return {
    expectedDurationMsByTokenIndex,
    durationUsesGroupMedianByTokenIndex,
    durationRatioByTokenIndex,
    fastTokenIndexes,
  };
}

function historyFeatures(
  answer: string,
  words: readonly string[],
  history: HistoryLookup,
): EvidenceFeatures {
  if (!history) return {};
  const exactPhraseHistory = history[normalizedEvidenceWord(answer)];
  const items =
    exactPhraseHistory === undefined
      ? words.map((word) => history[normalizedEvidenceWord(word)])
      : [exactPhraseHistory];
  const evidence = items.flatMap((item) => {
    if (!item) return [];
    const correct = Math.max(0, Number.isFinite(item.correctCount) ? item.correctCount : 0);
    const incorrect = Math.max(0, Number.isFinite(item.incorrectCount) ? item.incorrectCount : 0);
    const days = Math.max(
      0,
      Number.isFinite(item.daysSinceLastAttempt) ? item.daysSinceLastAttempt : 0,
    );
    if (correct + incorrect === 0) return [];
    // Half-life coefficients are engineering initials; they have not been fitted to this learner.
    const log2HalfLife = Math.max(
      0.5,
      Math.min(8, 4.25 + 0.7 * Math.log2(1 + correct) - 0.8 * Math.log2(1 + incorrect)),
    );
    const forgetting = 1 - Math.pow(2, -days / Math.pow(2, log2HalfLife));
    const errorRate = incorrect / (correct + incorrect);
    return [{ errorRate, forgetting }];
  });
  if (evidence.length === 0) return {};
  return {
    historyMiss: Math.max(
      ...evidence.map((item) => clamp(item.errorRate * 0.65 + item.forgetting * 0.35)),
    ),
    historyForgetting: Math.max(...evidence.map((item) => clamp(item.forgetting))),
  };
}

function featureValues(
  candidate: ClozeCandidate,
  difficulty: EvidenceFeatureInput['difficulty'],
  history: HistoryLookup,
  context: FeatureContext,
): EvidenceFeatures {
  const startIndex = context.tokenIndexesByStart.get(candidate.startOffset);
  const tokenIndexes: Array<{ token: (typeof context.tokens)[number]; index: number }> = [];
  if (startIndex !== undefined) {
    for (let index = startIndex; index < context.tokens.length; index += 1) {
      const token = context.tokens[index];
      if (!token || token.start >= candidate.endOffset) break;
      if (token.end <= candidate.endOffset) tokenIndexes.push({ token, index });
    }
  }
  const candidateTokens = tokenIndexes.map(({ token }) => token);
  const words = candidateTokens.map((token) => token.normalized);
  const features: EvidenceFeatures = {};

  const ranks = words.map(wordFrequencyRank).filter((rank): rank is number => rank !== undefined);
  if (ranks.length > 0) {
    const windows = {
      easy: [300, 3000],
      medium: [1000, 5000],
      hard: [2000, 12000],
    } as const;
    const [low, high] = windows[evidenceFeatureDifficulty(difficulty)];
    const center = (low + high) / 2;
    const halfWidth = (high - low) / 2;
    features.frequency = Math.max(
      ...ranks.map((rank) => clamp(1 - Math.abs(rank - center) / halfWidth)),
    );
  }
  features.frequencyRank = ranks.length > 0 ? clamp(Math.min(...ranks) / 20_000) : undefined;
  features.inflection = candidateTokens.some(isInflectedToken) ? 1 : 0;

  const historical = historyFeatures(candidate.answer, words, history);
  Object.assign(features, historical);

  const tokenIndexesComplete =
    tokenIndexes.length > 0 &&
    tokenIndexes[0]?.token.start === candidate.startOffset &&
    tokenIndexes.at(-1)?.token.end === candidate.endOffset &&
    tokenIndexes.length === candidate.hiddenWordCount;
  const confidenceRows = tokenIndexes.flatMap(({ token, index }) => {
    const word = context.confidenceAligned.get(index);
    return word ? [{ token, index, word }] : [];
  });
  if (!context.alignmentValid || !tokenIndexesComplete || confidenceRows.length === 0)
    return omitUndefined(features);

  const confidence = confidenceRows
    .map(({ word }) => word.confidence)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (confidence.length > 0 && context.medianConfidence !== null) {
    const candidateConfidence =
      confidence.reduce((sum, value) => sum + value, 0) / confidence.length;
    features.lowConfidence = clamp(
      (context.medianConfidence - candidateConfidence) / Math.max(0.1, context.medianConfidence),
    );
  }

  features.homophone = words.some((word) => HOMOPHONE_WORDS.has(word)) ? 1 : 0;
  features.minimalPair = words.some((word) => MINIMAL_PAIR_WORDS.has(word)) ? 1 : 0;
  features.negative = words.some((word) => NEGATIVE_FORMS.has(word)) ? 1 : 0;

  const rows = tokenIndexes.flatMap(({ token, index }) => {
    const word = context.aligned.get(index);
    return word ? [{ token, index, word }] : [];
  });
  const sentenceRate = rows[0]
    ? context.sentenceSyllableRates.get(rows[0].token.sentenceIndex)
    : undefined;
  if (rows.length === 0) return omitUndefined(features);
  const compressionValues = rows.flatMap(({ index }) => {
    const ratio = context.durationRatioByTokenIndex.get(index);
    return ratio === undefined ? [] : [clamp((1 - ratio) / 0.3)];
  });
  if (compressionValues.length > 0) {
    features.compression =
      compressionValues.reduce((sum, value) => sum + value, 0) / compressionValues.length;
  }
  if (sentenceRate !== undefined && context.medianSyllableRate > 0) {
    features.localRate = clamp((sentenceRate / context.medianSyllableRate - 1) / 1.5);
  }

  const linking = rows.flatMap(({ token, index }) => {
    const previousToken = context.tokens[index - 1];
    const previous = index > 0 ? context.aligned.get(index - 1) : undefined;
    const current = context.aligned.get(index);
    if (
      !previousToken ||
      !previous ||
      !current ||
      previousToken.sentenceIndex !== token.sentenceIndex
    )
      return [];
    const gap = current.timeStartMs - previous.timeEndMs;
    const links =
      /[^aeiouy]$/iu.test(previousToken.normalized) && /^[aeiouy]/iu.test(token.normalized);
    return [gap >= 0 && gap <= 80 && links ? 1 : 0];
  });
  if (linking.length > 0) features.linking = linking.some((value) => value === 1) ? 1 : 0;

  const unreleased = rows.flatMap(({ token, index }) => {
    const nextToken = context.tokens[index + 1];
    const nextWord = context.aligned.get(index + 1);
    if (!nextToken || !nextWord || nextToken.sentenceIndex !== token.sentenceIndex) return [];
    const endsInStop = /[td]$/iu.test(token.normalized);
    const nextStartsConsonant = /^[^aeiouy\p{N}]/iu.test(nextToken.normalized);
    return [endsInStop && nextStartsConsonant ? 1 : 0];
  });
  if (unreleased.length > 0)
    features.unreleasedEnding = unreleased.some((value) => value === 1) ? 1 : 0;

  features.weakWord = rows.some(({ token, index }) => {
    const ratio = context.durationRatioByTokenIndex.get(index);
    return (
      WEAK_WORDS.has(token.normalized) &&
      ratio !== undefined &&
      ratio <= EVIDENCE_REASON_THRESHOLDS.fastDurationRatio &&
      context.fastTokenIndexes.has(index)
    );
  })
    ? 1
    : 0;
  return omitUndefined(features);
}

function omitUndefined(features: EvidenceFeatures): EvidenceFeatures {
  return Object.fromEntries(
    Object.entries(features).filter((entry): entry is [string, number] => entry[1] !== undefined),
  ) as EvidenceFeatures;
}

export function extractEvidenceFeatures(input: EvidenceFeatureInput): EvidenceFeatures {
  const tokens = tokenizeClozeText(input.text);
  const context = createContext(tokens, input.alignedWords, input.alignmentValid === true);
  return featureValues(input.candidate, input.difficulty, input.history, context);
}

export function createEvidenceFeatureContext(input: {
  tokens: ReturnType<typeof tokenizeClozeText>;
  alignedWords?: readonly AlignedWord[];
  alignmentValid?: boolean;
}): FeatureContext {
  return createContext(input.tokens, input.alignedWords, input.alignmentValid === true);
}

export function calculateEvidenceFeatures(input: {
  candidate: ClozeCandidate;
  difficulty?: EvidenceFeatureInput['difficulty'];
  history?: HistoryLookup;
  context: FeatureContext;
}): EvidenceFeatures {
  return featureValues(input.candidate, input.difficulty, input.history, input.context);
}

export function getEvidenceReasonEvidence(
  candidate: ClozeCandidate,
  context: FeatureContext,
): EvidenceReasonEvidence {
  if (!context.alignmentValid) return { isReadFast: false, isUnclear: false };
  const startIndex = context.tokenIndexesByStart.get(candidate.startOffset);
  if (startIndex === undefined) return { isReadFast: false, isUnclear: false };
  const tokenIndexes: number[] = [];
  for (let index = startIndex; index < context.tokens.length; index += 1) {
    const token = context.tokens[index];
    if (!token || token.start >= candidate.endOffset) break;
    if (token.end <= candidate.endOffset) tokenIndexes.push(index);
  }
  if (tokenIndexes.length !== candidate.hiddenWordCount)
    return { isReadFast: false, isUnclear: false };
  return {
    isReadFast: tokenIndexes.some(
      (index) =>
        (context.durationRatioByTokenIndex.get(index) ?? 1) <=
          EVIDENCE_REASON_THRESHOLDS.fastDurationRatio && context.fastTokenIndexes.has(index),
    ),
    isUnclear: tokenIndexes.some((index) => {
      const confidence = context.confidenceAligned.get(index)?.confidence;
      return (
        confidence !== null &&
        confidence !== undefined &&
        confidence < EVIDENCE_REASON_THRESHOLDS.unclearConfidence &&
        context.lowConfidenceTokenIndexes.has(index)
      );
    }),
  };
}
