import type { AlignedWord, ClozeCandidate, RuleClozeOptions } from '../types.js';
import type { ClozeSelection } from '@listening/contracts';

export type EvidenceDifficulty = 'auto' | 'easy' | 'medium' | 'hard';
export type EvidenceFeatureDifficulty = Exclude<EvidenceDifficulty, 'auto'>;

export function evidenceFeatureDifficulty(
  difficulty: EvidenceDifficulty | undefined,
): EvidenceFeatureDifficulty {
  return difficulty === 'easy' || difficulty === 'hard' ? difficulty : 'medium';
}
export type EvidenceSelectionStrategy = 'quantile-v1' | 'absolute-v1';

export type EvidenceFeatureName =
  | 'compression'
  | 'localRate'
  | 'linking'
  | 'unreleasedEnding'
  | 'weakWord'
  | 'lowConfidence'
  | 'homophone'
  | 'minimalPair'
  | 'negative'
  | 'frequency'
  | 'frequencyRank'
  | 'inflection'
  | 'historyMiss'
  | 'historyForgetting';

export type EvidenceFeatures = Partial<Record<EvidenceFeatureName, number>>;

export interface WordAttemptHistory {
  correctCount: number;
  incorrectCount: number;
  daysSinceLastAttempt: number;
}

export interface EvidenceHistoryInput {
  history?: Readonly<Record<string, WordAttemptHistory>>;
}

export interface EvidenceClozeInput {
  text: string;
  options: RuleClozeOptions;
  difficulty?: EvidenceDifficulty;
  /** Center percentile used by automatic difficulty; ignored by legacy difficulty values. */
  level?: number;
  strategy?: EvidenceSelectionStrategy;
  alignedWords?: readonly AlignedWord[];
  alignmentValid?: boolean;
  history?: Readonly<Record<string, WordAttemptHistory>>;
  maxPerSentence?: number;
}

export interface EvidenceFeatureInput {
  text: string;
  candidate: ClozeCandidate;
  difficulty?: EvidenceDifficulty;
  alignedWords?: readonly AlignedWord[];
  alignmentValid?: boolean;
  history?: Readonly<Record<string, WordAttemptHistory>>;
}

export interface ScoredEvidenceCandidate extends ClozeCandidate {
  selection: ClozeSelection;
}

export interface EvidenceSelectionInput {
  text: string;
  candidates: readonly ScoredEvidenceCandidate[];
  options: RuleClozeOptions;
  difficulty?: EvidenceDifficulty;
  level?: number;
  strategy?: EvidenceSelectionStrategy;
  fallbackCandidates?: readonly ScoredEvidenceCandidate[];
  maxPerSentence?: number;
}
