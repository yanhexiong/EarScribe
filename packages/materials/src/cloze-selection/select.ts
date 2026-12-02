import { tokenizeClozeText } from '../cloze.js';
import type { ClozeCandidate } from '../types.js';
import { evidenceFeatureContributions, RULE_FALLBACK_SELECTOR_MODEL } from './model.js';
import type {
  EvidenceDifficulty,
  EvidenceFeatureDifficulty,
  EvidenceSelectionInput,
  ScoredEvidenceCandidate,
} from './types.js';

export const MISS_PROBABILITY_WINDOWS: Record<
  EvidenceFeatureDifficulty,
  readonly [number, number]
> = {
  easy: [0.15, 0.35],
  medium: [0.3, 0.55],
  hard: [0.5, 0.8],
};

export const QUANTILE_WINDOWS: Record<EvidenceFeatureDifficulty, readonly [number, number]> = {
  easy: [0.15, 0.45],
  medium: [0.4, 0.7],
  hard: [0.65, 0.95],
};

const automaticWindowHalfWidth = 0.15;

interface IndexedCandidate {
  candidate: ScoredEvidenceCandidate;
  startTokenIndex: number;
  endTokenIndex: number;
  sentenceIndex: number;
  words: string[];
}

function checkedMaxBlanks(value: number | undefined): number {
  const maxBlanks = value ?? Number.POSITIVE_INFINITY;
  if (
    !(maxBlanks > 0) ||
    (!Number.isInteger(maxBlanks) && maxBlanks !== Number.POSITIVE_INFINITY)
  ) {
    throw new RangeError('maxBlanks must be a positive integer.');
  }
  return maxBlanks;
}

function indexedCandidate(
  text: string,
  candidate: ScoredEvidenceCandidate,
  tokens: ReturnType<typeof tokenizeClozeText>,
  tokenIndexesByStart: ReadonlyMap<number, number>,
): IndexedCandidate | null {
  if (
    candidate.endOffset <= candidate.startOffset ||
    candidate.endOffset > text.length ||
    text.slice(candidate.startOffset, candidate.endOffset) !== candidate.answer ||
    !Number.isFinite(candidate.selection.pMiss) ||
    candidate.selection.pMiss < 0 ||
    candidate.selection.pMiss > 1
  ) {
    return null;
  }
  const startTokenIndex = tokenIndexesByStart.get(candidate.startOffset);
  if (startTokenIndex === undefined) return null;
  const first = tokens[startTokenIndex];
  if (!first) return null;
  const selectedTokens: typeof tokens = [];
  let endTokenIndex = startTokenIndex;
  while (endTokenIndex < tokens.length) {
    const token = tokens[endTokenIndex];
    if (!token || token.start >= candidate.endOffset) break;
    if (token.end > candidate.endOffset || token.sentenceIndex !== first.sentenceIndex) return null;
    selectedTokens.push(token);
    endTokenIndex += 1;
  }
  const last = selectedTokens.at(-1);
  if (selectedTokens.length !== candidate.hiddenWordCount || last?.end !== candidate.endOffset) {
    return null;
  }
  return {
    candidate,
    startTokenIndex,
    endTokenIndex,
    sentenceIndex: first.sentenceIndex,
    words: selectedTokens.map((token) => token.normalized),
  };
}

function candidateOrder(left: IndexedCandidate, right: IndexedCandidate): number {
  return (
    left.startTokenIndex - right.startTokenIndex ||
    left.endTokenIndex - right.endTokenIndex ||
    left.candidate.selection.pMiss - right.candidate.selection.pMiss ||
    left.candidate.answer.localeCompare(right.candidate.answer)
  );
}

function indexCandidates(
  input: EvidenceSelectionInput,
  candidates: readonly ScoredEvidenceCandidate[],
  tokens: ReturnType<typeof tokenizeClozeText>,
): IndexedCandidate[] {
  const tokenIndexesByStart = new Map(tokens.map((token, index) => [token.start, index]));
  const indexed = candidates
    .map((candidate) => indexedCandidate(input.text, candidate, tokens, tokenIndexesByStart))
    .filter((candidate): candidate is IndexedCandidate => candidate !== null)
    .sort(candidateOrder);
  const unique = new Map<string, IndexedCandidate>();
  for (const candidate of indexed) {
    const key = `${candidate.candidate.startOffset}:${candidate.candidate.endOffset}`;
    if (!unique.has(key)) unique.set(key, candidate);
  }
  return [...unique.values()];
}

function hasPositiveContribution(
  candidate: ScoredEvidenceCandidate,
  input: EvidenceSelectionInput,
) {
  const contributions = evidenceFeatureContributions(
    candidate.selection.features,
    input.options.mode,
  );
  return Object.values(contributions).some((value) => typeof value === 'number' && value > 0);
}

function quantile(values: readonly number[], probability: number): number {
  if (values.length === 0) return 0;
  const position = (values.length - 1) * probability;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const lower = values[lowerIndex] ?? 0;
  const upper = values[upperIndex] ?? lower;
  return lower + (upper - lower) * (position - lowerIndex);
}

function rankByWindow(
  candidates: readonly IndexedCandidate[],
  minimum: number,
  maximum: number,
  center: number,
): { inWindow: IndexedCandidate[]; outOfWindow: IndexedCandidate[] } {
  const inWindow = candidates
    .filter(
      (item) =>
        item.candidate.selection.pMiss >= minimum && item.candidate.selection.pMiss <= maximum,
    )
    .sort(
      (left, right) =>
        Math.abs(left.candidate.selection.pMiss - center) -
          Math.abs(right.candidate.selection.pMiss - center) || candidateOrder(left, right),
    );
  const distance = (probability: number) =>
    probability < minimum ? minimum - probability : probability - maximum;
  const outOfWindow = candidates
    .filter(
      (item) =>
        item.candidate.selection.pMiss < minimum || item.candidate.selection.pMiss > maximum,
    )
    .sort(
      (left, right) =>
        distance(left.candidate.selection.pMiss) - distance(right.candidate.selection.pMiss) ||
        candidateOrder(left, right),
    );
  return { inWindow, outOfWindow };
}

function conflicts(candidate: IndexedCandidate, selected: readonly IndexedCandidate[]): boolean {
  return selected.some((existing) => {
    const overlaps =
      candidate.startTokenIndex < existing.endTokenIndex &&
      existing.startTokenIndex < candidate.endTokenIndex;
    const adjacent =
      candidate.startTokenIndex <= existing.endTokenIndex &&
      existing.startTokenIndex <= candidate.endTokenIndex;
    return overlaps || adjacent;
  });
}

function repeatedWord(candidate: IndexedCandidate, wordUses: ReadonlyMap<string, number>): boolean {
  const localUses = new Map<string, number>();
  for (const word of candidate.words) localUses.set(word, (localUses.get(word) ?? 0) + 1);
  return [...localUses].some(([word, count]) => (wordUses.get(word) ?? 0) + count > 2);
}

function selectWithinBudget(
  input: EvidenceSelectionInput,
  tokens: ReturnType<typeof tokenizeClozeText>,
): ClozeCandidate[] {
  if (
    input.maxPerSentence !== undefined &&
    (!Number.isInteger(input.maxPerSentence) || input.maxPerSentence < 1)
  ) {
    throw new RangeError('maxPerSentence must be a positive integer.');
  }
  if (input.options.mode === 'manual') return [];
  const ratio = input.options.targetHiddenWordRatio ?? 0.2;
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    throw new RangeError('targetHiddenWordRatio must be between 0 and 1.');
  }
  if (ratio === 0) return [];
  const maxBlanks = checkedMaxBlanks(input.options.maxBlanks);
  const difficulty = input.difficulty ?? 'medium';
  if (tokens.length === 0) return [];
  const hiddenWordBudget = Math.ceil(tokens.length * ratio);
  const blankBudget = Math.min(maxBlanks, hiddenWordBudget);
  const sentenceWordCounts = new Map<number, number>();
  for (const token of tokens) {
    sentenceWordCounts.set(
      token.sentenceIndex,
      (sentenceWordCounts.get(token.sentenceIndex) ?? 0) + 1,
    );
  }
  const sentenceCap = (sentenceIndex: number): number => {
    if (input.maxPerSentence !== undefined) return input.maxPerSentence;
    return Math.max(1, Math.ceil((sentenceWordCounts.get(sentenceIndex) ?? 1) / 5));
  };
  const evidence = indexCandidates(input, input.candidates, tokens).filter(
    ({ candidate }) =>
      candidate.selection.model !== RULE_FALLBACK_SELECTOR_MODEL &&
      hasPositiveContribution(candidate, input),
  );
  const fallback = indexCandidates(input, input.fallbackCandidates ?? [], tokens).filter(
    ({ candidate }) => candidate.selection.model.endsWith(':rules-fallback-v1'),
  );
  const strategy = input.strategy ?? 'quantile-v1';
  let minimum: number;
  let maximum: number;
  let center: number;
  const sortedMiss = evidence
    .map(({ candidate }) => candidate.selection.pMiss)
    .sort((left, right) => left - right);
  if (difficulty === 'auto') {
    const level = clampLevel(input.level ?? 0.3);
    minimum = quantile(sortedMiss, clampLevel(level - automaticWindowHalfWidth));
    maximum = quantile(sortedMiss, clampLevel(level + automaticWindowHalfWidth));
    center = quantile(sortedMiss, level);
  } else if (strategy === 'absolute-v1') {
    [minimum, maximum] = MISS_PROBABILITY_WINDOWS[difficulty];
    center = (minimum + maximum) / 2;
  } else {
    const [lowQuantile, highQuantile] = QUANTILE_WINDOWS[difficulty];
    minimum = quantile(sortedMiss, lowQuantile);
    maximum = quantile(sortedMiss, highQuantile);
    center = quantile(sortedMiss, (lowQuantile + highQuantile) / 2);
  }
  const { inWindow, outOfWindow } = rankByWindow(evidence, minimum, maximum, center);
  const selected: IndexedCandidate[] = [];
  const wordUses = new Map<string, number>();
  const sentenceUses = new Map<number, number>();
  let hiddenWords = 0;

  for (const candidate of [...inWindow, ...outOfWindow, ...fallback.sort(candidateOrder)]) {
    if (
      selected.length >= blankBudget ||
      hiddenWords + candidate.candidate.hiddenWordCount > hiddenWordBudget
    ) {
      continue;
    }
    if (conflicts(candidate, selected) || repeatedWord(candidate, wordUses)) continue;
    if ((sentenceUses.get(candidate.sentenceIndex) ?? 0) >= sentenceCap(candidate.sentenceIndex))
      continue;
    selected.push(candidate);
    hiddenWords += candidate.candidate.hiddenWordCount;
    sentenceUses.set(candidate.sentenceIndex, (sentenceUses.get(candidate.sentenceIndex) ?? 0) + 1);
    for (const word of candidate.words) wordUses.set(word, (wordUses.get(word) ?? 0) + 1);
  }
  return selected
    .sort((left, right) => left.startTokenIndex - right.startTokenIndex)
    .map(({ candidate }) => candidate);
}

function clampLevel(level: number): number {
  if (!Number.isFinite(level)) throw new RangeError('difficulty level must be finite.');
  return Math.min(0.95, Math.max(0.05, level));
}

export function selectEvidenceClozeCandidates(input: EvidenceSelectionInput): ClozeCandidate[] {
  return selectWithinBudget(input, tokenizeClozeText(input.text));
}

export function selectEvidenceClozeCandidatesWithTokens(
  input: EvidenceSelectionInput,
  tokens: ReturnType<typeof tokenizeClozeText>,
): ClozeCandidate[] {
  return selectWithinBudget(input, tokens);
}
