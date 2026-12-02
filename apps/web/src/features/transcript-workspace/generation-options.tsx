import { PlatformSettingsLink } from '../../platform/links';
import type { ExerciseMode } from '@listening/contracts';
import { levelStep, sessionAccuracy, useClozeLevel } from '../cloze-level/use-cloze-level';
import type { ProviderStatus } from '../../lib/provider-status';
import { useCopy } from '../../i18n/context';
import { translate, type Locale } from '../../i18n/messages';

const generationModes: Array<{ value: ExerciseMode; label: string }> = [
  { value: 'comprehensive', label: '综合' },
  { value: 'vocabulary', label: '词汇短语' },
  { value: 'listening_discrimination', label: '听辨' },
];

export type ClozeGenerationMethod = 'rules' | 'evidence' | 'ai';

/** How the next automatic cloze is made. Listening-difficulty blanks follow the learner level. */
export interface ClozeGenerationChoice {
  method: ClozeGenerationMethod;
}

export const DEFAULT_CLOZE_GENERATION: ClozeGenerationChoice = { method: 'rules' };

/** Labels for exercises generated before difficulty became automatic. */
const legacyDifficultyLabels: Record<string, string> = {
  easy: '轻松',
  medium: '适中',
  hard: '挑战',
};

/** Restores the method an exercise was generated with; anything unknown falls back to rules. */
export function generationChoiceFrom(
  settings: Record<string, unknown> | undefined,
): ClozeGenerationChoice {
  if (settings?.useAI === true) return { method: 'ai' };
  if (settings?.selector === 'evidence') return { method: 'evidence' };
  return DEFAULT_CLOZE_GENERATION;
}

export function describeGenerationSettings(
  settings: Record<string, unknown> | undefined,
  locale: Locale = 'zh-CN',
): string {
  if (!settings || typeof settings.useAI !== 'boolean') return translate(locale, '手动挖空');
  const choice = generationChoiceFrom(settings);
  if (choice.method === 'ai') return translate(locale, 'AI 生成');
  if (choice.method !== 'evidence') return translate(locale, '本地规则生成');
  if (typeof settings.level === 'number')
    return translate(
      locale,
      '按听力难点生成（难度 {0}/10）',
      'Listening difficulty (level {0}/10)',
      [levelStep(settings.level)],
    );
  const legacy = legacyDifficultyLabels[String(settings.difficulty)];
  return legacy
    ? translate(locale, '按听力难点生成（{0}）', 'Listening difficulty ({0})', [
        translate(locale, legacy),
      ])
    : translate(locale, '按听力难点生成');
}

export function GenerationOptions({
  mode,
  onModeChange,
  ratio,
  onRatioChange,
  generation,
  onGenerationChange,
  textProviderStatus,
  clozeModel,
}: {
  mode: ExerciseMode;
  onModeChange: (value: ExerciseMode) => void;
  ratio: number;
  onRatioChange: (value: number) => void;
  generation: ClozeGenerationChoice;
  onGenerationChange: (value: ClozeGenerationChoice) => void;
  textProviderStatus: ProviderStatus;
  clozeModel: string;
}) {
  const t = useCopy();
  const aiReady = textProviderStatus === 'ready';
  const providerMessage =
    textProviderStatus === 'loading'
      ? '正在检查文字模型配置…'
      : textProviderStatus === 'unavailable'
        ? '无法读取文字模型配置，AI 生成暂不可用。'
        : '';

  return (
    <div className="generation-settings">
      <fieldset className="generation-fieldset">
        <legend>{t('训练模式')}</legend>
        <div
          className="segmented-control generation-mode-control"
          role="group"
          aria-label={t('训练模式')}
        >
          {generationModes.map((option) => (
            <button
              type="button"
              key={option.value}
              className={mode === option.value ? 'is-active' : ''}
              aria-pressed={mode === option.value}
              onClick={() => onModeChange(option.value)}
            >
              {t(option.label)}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="generation-ratio-control">
        <span>
          {t('隐藏词比例 ')}
          <b>{ratio}%</b>
        </span>
        <input
          type="range"
          min="5"
          max="60"
          step="5"
          value={ratio}
          aria-label={t('隐藏词比例')}
          onChange={(event) => onRatioChange(Number(event.target.value))}
        />
      </label>
      <fieldset className="generation-fieldset">
        <legend>{t('生成方式')}</legend>
        <div
          className="segmented-control generation-method-control"
          role="group"
          aria-label={t('生成方式')}
        >
          {(
            [
              ['rules', '常规规则'],
              ['evidence', '听力难点（试用）'],
            ] as const
          ).map(([method, label]) => (
            <button
              type="button"
              key={method}
              className={generation.method === method ? 'is-active' : ''}
              aria-pressed={generation.method === method}
              onClick={() => onGenerationChange({ method })}
            >
              {t(label)}
            </button>
          ))}
          <button
            type="button"
            className={generation.method === 'ai' ? 'is-active' : ''}
            aria-pressed={generation.method === 'ai'}
            disabled={!aiReady}
            data-tooltip={aiReady ? undefined : t('请先配置文字模型')}
            onClick={() => onGenerationChange({ method: 'ai' })}
          >
            {t('AI 辅助')}
          </button>
        </div>
        {generation.method === 'evidence' ? <EvidenceLevelNote /> : null}
        {/* Readiness only matters for AI; a missing model still explains why AI is disabled. */}
        <div
          className="generation-provider-status"
          role="status"
          hidden={aiReady && generation.method !== 'ai'}
        >
          {providerMessage ? <span>{t(providerMessage)}</span> : null}
          <span>
            {t('当前模型：{0}', 'Current model: {0}', [
              clozeModel || t('未配置', 'Not configured'),
            ])}
          </span>
          <PlatformSettingsLink className="text-link">
            {t('更换模型', 'Change model')}
          </PlatformSettingsLink>
        </div>
      </fieldset>
      <p className="generation-policy-note">
        {t(
          '默认至少 75% 为单词空，少量短语限 2–3 词；空之间保留可见词。按隐藏词比例控制题量。生成结果需校对后发布。',
        )}
      </p>
    </div>
  );
}

/** What “automatic” means right now: the learner level the next generation will use. */
function EvidenceLevelNote() {
  const t = useCopy();
  const state = useClozeLevel();
  const view = state.status === 'ready' ? state.view : null;
  const latest = view?.history.at(-1);
  return (
    <div className="generation-evidence">
      <p className="generation-level" role="status">
        <strong>
          {t('自动难度')}
          {view ? <b>{view.step}/10</b> : null}
        </strong>
        <span>
          {state.status === 'loading'
            ? t('正在读取你的练习记录…')
            : state.status === 'rebuilding'
              ? t('正在整理练习记录，整理完再生成会按你的水平出题。')
              : state.status === 'error'
                ? t(state.message)
                : !view || view.basis.sessions === 0
                  ? t('还没有完成的听写，先从偏易开始。')
                  : t('根据最近 {0} 次练习{1}。', undefined, [
                      view.basis.sessions,
                      latest ? t('，上次答对 {0}%', undefined, [sessionAccuracy(latest.miss)]) : '',
                    ])}
        </span>
      </p>
      <p className="generation-evidence__note">
        {t(
          '按每个词在音频里的时长、语速和你以前的作答挑选难听清的词，每个空会附上理由。答对率高于 85% 会逐步加难，低于 75% 会放缓。',
        )}
      </p>
    </div>
  );
}
