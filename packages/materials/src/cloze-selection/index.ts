import { generateRuleClozes, tokenizeClozeText } from '../cloze.js';
import type { ClozeCandidate, ClozeGenerationResult } from '../types.js';
import { collectEvidenceCandidates, normalizedEvidenceWord } from './candidates.js';
import {
  calculateEvidenceFeatures,
  createEvidenceFeatureContext,
  getEvidenceReasonEvidence,
} from './features.js';
import {
  ABSOLUTE_EVIDENCE_SELECTOR_MODEL,
  EVIDENCE_SELECTOR_MODEL,
  RULE_FALLBACK_SELECTOR_MODEL,
  ruleFallbackModel,
  scoreEvidenceFeatures,
  selectorModel,
} from './model.js';
import { EVIDENCE_REASON_THRESHOLDS, explainEvidenceFeatures } from './reasons.js';
import {
  selectEvidenceClozeCandidates,
  selectEvidenceClozeCandidatesWithTokens,
} from './select.js';
import type {
  EvidenceClozeInput,
  EvidenceFeatureDifficulty,
  EvidenceFeatureInput,
  EvidenceFeatures,
  EvidenceSelectionStrategy,
  ScoredEvidenceCandidate,
} from './types.js';
import { evidenceFeatureDifficulty } from './types.js';

export * from './types.js';
export {
  countEvidenceSyllables,
  createEvidenceFeatureContext,
  extractEvidenceFeatures,
} from './features.js';
export {
  ABSOLUTE_EVIDENCE_SELECTOR_MODEL,
  EVIDENCE_SELECTOR_MODEL,
  RULE_FALLBACK_SELECTOR_MODEL,
  evidenceFeatureContributions,
  scoreEvidenceFeatures,
} from './model.js';
export {
  EVIDENCE_REASON_THRESHOLDS,
  EVIDENCE_REASON_THRESHOLDS_VERSION,
  explainEvidenceFeatures,
} from './reasons.js';
export {
  MISS_PROBABILITY_WINDOWS,
  QUANTILE_WINDOWS,
  selectEvidenceClozeCandidates,
} from './select.js';

export function getEvidenceHistoryTerms(
  text: string,
  options: EvidenceClozeInput['options'],
): string[] {
  const tokens = tokenizeClozeText(text);
  return [
    ...new Set(
      collectEvidenceCandidates(text, tokens, options).map((item) =>
        normalizedEvidenceWord(item.candidate.answer),
      ),
    ),
  ];
}

function scoreCandidate(
  candidate: ClozeCandidate,
  features: EvidenceFeatures,
  input: EvidenceClozeInput,
  difficulty: EvidenceClozeInput['difficulty'],
  reasonEvidence: Parameters<typeof explainEvidenceFeatures>[3],
): ScoredEvidenceCandidate {
  const reasons = explainEvidenceFeatures(features, input.options.mode, difficulty, reasonEvidence);
  return {
    ...candidate,
    selection: {
      model: selectorModel(input.strategy),
      pMiss: scoreEvidenceFeatures(features, input.options.mode),
      reasons:
        reasons.length > 0
          ? reasons
          : [vocabularyReason(features.frequencyRank, evidenceFeatureDifficulty(difficulty))],
      features,
    },
  };
}

export function scoreEvidenceCandidate(
  input: EvidenceFeatureInput & { mode?: EvidenceClozeInput['options']['mode'] },
): ScoredEvidenceCandidate {
  const tokens = tokenizeClozeText(input.text);
  const context = createEvidenceFeatureContext({
    tokens,
    alignedWords: input.alignedWords,
    alignmentValid: input.alignmentValid === true,
  });
  const features = calculateEvidenceFeatures({ ...input, context });
  const reasons = explainEvidenceFeatures(
    features,
    input.mode,
    input.difficulty,
    getEvidenceReasonEvidence(input.candidate, context),
  );
  return {
    ...input.candidate,
    selection: {
      model: EVIDENCE_SELECTOR_MODEL,
      pMiss: scoreEvidenceFeatures(features, input.mode),
      reasons:
        reasons.length > 0
          ? reasons
          : [vocabularyReason(features.frequencyRank, evidenceFeatureDifficulty(input.difficulty))],
      features,
    },
  };
}

function scoreAllEvidenceCandidates(
  input: EvidenceClozeInput,
  tokens: ReturnType<typeof tokenizeClozeText>,
  context: ReturnType<typeof createEvidenceFeatureContext>,
  featureDifficulty: EvidenceClozeInput['difficulty'],
): ScoredEvidenceCandidate[] {
  return collectEvidenceCandidates(input.text, tokens, input.options).map((entry) => {
    const features = calculateEvidenceFeatures({
      candidate: entry.candidate,
      difficulty: featureDifficulty,
      history: input.history,
      context,
    });
    return scoreCandidate(
      entry.candidate,
      features,
      input,
      featureDifficulty,
      getEvidenceReasonEvidence(entry.candidate, context),
    );
  });
}

/** Scores every eligible word/phrase candidate against one material-wide feature context. */
export function scoreEvidenceClozeCandidates(input: EvidenceClozeInput): ScoredEvidenceCandidate[] {
  const strategy: EvidenceSelectionStrategy = input.strategy ?? 'quantile-v1';
  const featureDifficulty =
    strategy === 'quantile-v1' ? 'medium' : evidenceFeatureDifficulty(input.difficulty);
  const tokens = tokenizeClozeText(input.text);
  if (tokens.length === 0 || input.options.mode === 'manual') return [];
  const context = createEvidenceFeatureContext({
    tokens,
    alignedWords: input.alignmentValid === true ? input.alignedWords : undefined,
    alignmentValid: input.alignmentValid === true,
  });
  return scoreAllEvidenceCandidates(input, tokens, context, featureDifficulty);
}

export function generateEvidenceClozes(input: EvidenceClozeInput): ClozeGenerationResult {
  const strategy: EvidenceSelectionStrategy = input.strategy ?? 'quantile-v1';
  const model = selectorModel(strategy);
  const featureDifficulty =
    strategy === 'quantile-v1' ? 'medium' : evidenceFeatureDifficulty(input.difficulty);
  const tokens = tokenizeClozeText(input.text);
  if (tokens.length === 0 || input.options.mode === 'manual') {
    return { candidates: [], generator: model };
  }
  const alignedWords = input.alignmentValid === true ? input.alignedWords : undefined;
  const context = createEvidenceFeatureContext({
    tokens,
    alignedWords,
    alignmentValid: input.alignmentValid === true,
  });
  const scored = scoreAllEvidenceCandidates(input, tokens, context, featureDifficulty);
  const ruleCandidates = generateRuleClozes(input.text, {
    ...input.options,
    targetHiddenWordRatio: 1,
    maxBlanks: Number.POSITIVE_INFINITY,
  });
  const fallbackCandidates: ScoredEvidenceCandidate[] = ruleCandidates.map((candidate) => ({
    ...candidate,
    selection: {
      model: ruleFallbackModel(strategy),
      pMiss: scoreEvidenceFeatures({}, input.options.mode),
      reasons: ['规则补位'],
      features: {},
    },
  }));
  const selected = selectEvidenceClozeCandidatesWithTokens(
    {
      text: input.text,
      candidates: scored,
      options: input.options,
      difficulty: input.difficulty,
      level: input.level,
      strategy,
      fallbackCandidates,
      maxPerSentence: input.maxPerSentence,
    },
    tokens,
  );
  return { candidates: selected, generator: model };
}

function vocabularyReason(
  normalizedRank: number | undefined,
  difficulty: EvidenceFeatureDifficulty,
): string {
  const [low, high] = EVIDENCE_REASON_THRESHOLDS.frequencyWindows[difficulty];
  const rank = normalizedRank === undefined ? Number.POSITIVE_INFINITY : normalizedRank * 20_000;
  return rank <= (low + high) / 2 ? '常用词' : '较少见';
}
