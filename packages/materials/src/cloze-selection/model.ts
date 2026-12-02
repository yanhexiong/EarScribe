import type { RuleClozeOptions } from '../types.js';
import type { EvidenceFeatures } from './types.js';

export const EVIDENCE_SELECTOR_MODEL = 'cloze-selection-v1-quantile-v1';
export const ABSOLUTE_EVIDENCE_SELECTOR_MODEL = 'cloze-selection-v1-absolute-v1';
export const RULE_FALLBACK_SELECTOR_MODEL = 'cloze-selection-v1-quantile-v1:rules-fallback-v1';

export function selectorModel(strategy: 'quantile-v1' | 'absolute-v1' = 'quantile-v1'): string {
  return strategy === 'quantile-v1' ? EVIDENCE_SELECTOR_MODEL : ABSOLUTE_EVIDENCE_SELECTOR_MODEL;
}

export function ruleFallbackModel(strategy: 'quantile-v1' | 'absolute-v1' = 'quantile-v1'): string {
  return `${selectorModel(strategy)}:rules-fallback-v1`;
}

type EvidenceGroup = 'A' | 'B' | 'C';
type WeightedFeature = Exclude<keyof EvidenceFeatures, 'frequencyRank'>;

const FEATURE_GROUPS: Record<WeightedFeature, EvidenceGroup> = {
  compression: 'A',
  localRate: 'A',
  linking: 'A',
  unreleasedEnding: 'A',
  weakWord: 'A',
  lowConfidence: 'A',
  homophone: 'A',
  minimalPair: 'A',
  negative: 'A',
  frequency: 'B',
  inflection: 'B',
  historyMiss: 'C',
  historyForgetting: 'C',
};

const FEATURE_WEIGHTS: Record<WeightedFeature, number> = {
  compression: 0.55, // 工程初值：压缩最直接对应弱读难度；尚未由盲测拟合。
  localRate: 0.32, // 工程初值：局部语速是辅助线索；尚未由盲测拟合。
  linking: 0.4, // 工程初值：短间隔连读作为中等强度线索；尚未由盲测拟合。
  unreleasedEnding: 0.35, // 工程初值：词尾失爆作为辅助线索；尚未由盲测拟合。
  weakWord: 0.45, // 工程初值：压缩弱读虚词增加听辨难度；尚未由盲测拟合。
  lowConfidence: 0.18, // 工程初值：对齐置信度噪声较大，权重偏低；尚未由盲测拟合。
  homophone: 0.3, // 工程初值：同音歧义增加辨认难度；尚未由盲测拟合。
  minimalPair: 0.4, // 工程初值：最小对立词更易混淆；尚未由盲测拟合。
  negative: 0.5, // 工程初值：漏听否定词会反转含义；尚未由盲测拟合。
  frequency: 0.45, // 工程初值：中高频词更适合练习；词频排名未校准概率。
  inflection: 0.2, // 工程初值：词形变化作为较弱词汇线索；尚未由盲测拟合。
  historyMiss: 0.62, // 工程初值：既往错答作为个人化信号；尚未由盲测拟合。
  historyForgetting: 0.3, // 工程初值：半衰期遗忘率作为历史补充线索。
};

const MODE_GROUP_WEIGHTS: Record<
  NonNullable<RuleClozeOptions['mode']>,
  Record<EvidenceGroup, number>
> = {
  comprehensive: { A: 1, B: 1, C: 1 },
  vocabulary: { A: 0.2, B: 0.6, C: 0.2 },
  listening_discrimination: { A: 0.6, B: 0.2, C: 0.2 },
  manual: { A: 1, B: 1, C: 1 },
};

const INTERCEPT = -1.5; // 工程初值：缺少特征时维持较低基线；不是观测到的错答率。

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exponential = Math.exp(value);
  return exponential / (1 + exponential);
}

function groupWeights(mode: RuleClozeOptions['mode']): Record<EvidenceGroup, number> {
  return MODE_GROUP_WEIGHTS[mode ?? 'comprehensive'];
}

function activeGroupWeight(
  features: EvidenceFeatures,
  configured: Record<EvidenceGroup, number>,
): number {
  const active = new Set<EvidenceGroup>();
  for (const [name, value] of Object.entries(features)) {
    if (name === 'frequencyRank' || typeof value !== 'number' || !Number.isFinite(value)) continue;
    const group = FEATURE_GROUPS[name as WeightedFeature];
    if (group) active.add(group);
  }
  return [...active].reduce((sum, group) => sum + configured[group], 0);
}

export function evidenceFeatureContributions(
  features: EvidenceFeatures,
  mode: RuleClozeOptions['mode'] = 'comprehensive',
): Partial<Record<WeightedFeature, number>> {
  const configured = groupWeights(mode);
  const availableGroupWeight = activeGroupWeight(features, configured);
  if (availableGroupWeight === 0) return {};
  const contributions: Partial<Record<WeightedFeature, number>> = {};
  for (const [name, value] of Object.entries(features)) {
    if (name === 'frequencyRank' || typeof value !== 'number' || !Number.isFinite(value)) continue;
    const featureName = name as WeightedFeature;
    const group = FEATURE_GROUPS[featureName];
    const redistributedGroupWeight = configured[group] / availableGroupWeight;
    contributions[featureName] =
      FEATURE_WEIGHTS[featureName] * redistributedGroupWeight * Math.max(0, Math.min(1, value));
  }
  return contributions;
}

export function scoreEvidenceFeatures(
  features: EvidenceFeatures,
  mode: RuleClozeOptions['mode'] = 'comprehensive',
): number {
  const contributions = evidenceFeatureContributions(features, mode);
  const logit =
    INTERCEPT + Object.values(contributions).reduce((sum, value) => sum + (value ?? 0), 0);
  return sigmoid(logit);
}
