import type { RuleClozeOptions } from '../types.js';
import type { EvidenceReasonEvidence } from './features.js';
import { evidenceFeatureContributions } from './model.js';
import {
  evidenceFeatureDifficulty,
  type EvidenceDifficulty,
  type EvidenceFeatures,
} from './types.js';

export const EVIDENCE_REASON_THRESHOLDS_VERSION = 'cloze-reasons-v2';
export const EVIDENCE_REASON_THRESHOLDS = {
  // A 0.7 duration ratio is a clear shortening; the group percentile removes ordinary reductions.
  fastDurationRatio: 0.7,
  fastGroupPercentile: 0.2,
  // A 20% higher syllable rate separates unusually rapid sentences from typical speech.
  fastSentenceRateRatio: 1.2,
  // 0.6 is a conservative clarity threshold; the material's bottom fifth excludes its normal tail.
  unclearConfidence: 0.6,
  unclearMaterialPercentile: 0.2,
  frequencyWindows: {
    easy: [300, 3000],
    medium: [1000, 5000],
    hard: [2000, 12000],
  },
} as const;

const REASON_LABELS = {
  compression: '读得很快',
  localRate: '语速快',
  linking: '连读',
  unreleasedEnding: '词尾易丢',
  weakWord: '弱读',
  lowConfidence: '发音含糊',
  homophone: '同音词',
  minimalPair: '易混词',
  negative: '否定',
  inflection: '词形',
  historyMiss: '你以前错过',
  historyForgetting: '你以前错过',
} as const;

export function explainEvidenceFeatures(
  features: EvidenceFeatures,
  mode: RuleClozeOptions['mode'] = 'comprehensive',
  difficulty: EvidenceDifficulty = 'medium',
  evidence: EvidenceReasonEvidence = { isReadFast: false, isUnclear: false },
): string[] {
  const contributions = evidenceFeatureContributions(features, mode);
  const reasons: Array<{ reason: string; contribution: number; name: string }> = Object.entries(
    contributions,
  )
    .flatMap(([name, contribution]) => {
      if (contribution <= 0) return [];
      const reason = REASON_LABELS[name as keyof typeof REASON_LABELS];
      if (name === 'compression' && !evidence.isReadFast) return [];
      if (name === 'localRate') {
        const minimumFeature = (EVIDENCE_REASON_THRESHOLDS.fastSentenceRateRatio - 1) / 1.5;
        if ((features.localRate ?? 0) < minimumFeature) return [];
      }
      if (name === 'lowConfidence' && !evidence.isUnclear) return [];
      return reason ? [{ reason, contribution, name }] : [];
    })
    .filter((item) => item.reason !== '弱读' || (features.weakWord ?? 0) > 0)
    .filter((item) => item.reason !== '你以前错过' || (features.historyMiss ?? 0) > 0)
    .sort(
      (left, right) =>
        right.contribution - left.contribution || left.name.localeCompare(right.name),
    );

  const rank = features.frequencyRank === undefined ? undefined : features.frequencyRank * 20_000;
  const [low, high] =
    EVIDENCE_REASON_THRESHOLDS.frequencyWindows[evidenceFeatureDifficulty(difficulty)];
  const center = (low + high) / 2;
  if ((features.frequency ?? 0) > 0 && rank !== undefined) {
    reasons.push({
      reason: rank <= center ? '常用词' : '较少见',
      contribution: contributions.frequency ?? 0,
      name: 'frequency',
    });
  }

  const unique: string[] = [];
  for (const item of reasons.sort(
    (left, right) => right.contribution - left.contribution || left.name.localeCompare(right.name),
  )) {
    if (!unique.includes(item.reason)) unique.push(item.reason);
    if (unique.length === 3) break;
  }
  return unique;
}
