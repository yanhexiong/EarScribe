import { StudioSelect, StudioOption, StudioOptionGroup } from '../../components/studio-select';
import { AlertTriangle, Ban, Check, LoaderCircle } from 'lucide-react';
import { useCopy } from '../../i18n/context';
import type {
  ModelFeatureAssignment,
  ModelFeatureKey,
  ModelSettingsView,
} from '@listening/contracts';
import {
  assignmentValue,
  FEATURES,
  featureOptions,
  OFF_OPTION,
  parseAssignmentValue,
  type FeatureInfo,
} from './model-catalog';

export function FeatureAssignments({
  view,
  saving,
  disabled,
  onChange,
}: {
  view: ModelSettingsView;
  saving: ModelFeatureKey | null;
  disabled: boolean;
  onChange: (feature: ModelFeatureKey, value: ModelFeatureAssignment) => void;
}) {
  const t = useCopy();
  return (
    <div className="feature-models" aria-label={t('功能使用的模型')}>
      {FEATURES.map((feature) => (
        <FeatureRow
          key={feature.key}
          feature={feature}
          view={view}
          saving={saving === feature.key}
          disabled={disabled || saving !== null}
          onChange={(value) => onChange(feature.key, value)}
        />
      ))}
    </div>
  );
}

function FeatureRow({
  feature,
  view,
  saving,
  disabled,
  onChange,
}: {
  feature: FeatureInfo;
  view: ModelSettingsView;
  saving: boolean;
  disabled: boolean;
  onChange: (value: ModelFeatureAssignment) => void;
}) {
  const t = useCopy();
  const assigned = view.features[feature.key];
  const status = view.resolvedFeatures[feature.key];
  const groups = featureOptions(view.providers, feature.capability);
  const current = assignmentValue(assigned);
  const listed = groups.some((group) => group.options.some((option) => option.value === current));
  const fallback = view.resolvedFeatures.defaultText;
  const emptyLabel = feature.followsDefault
    ? fallback.model
      ? t('跟随默认（{0}）', 'Use default ({0})', [fallback.model])
      : t('跟随默认（未设置）', 'Use default (unset)')
    : groups.length
      ? t('未设置')
      : feature.capability === 'speech'
        ? t('没有语音转写模型', 'No transcription models')
        : feature.capability === 'tts'
          ? t('没有语音合成模型', 'No text-to-speech models')
          : t('没有可用的模型', 'No available models');
  const selectId = 'feature-model-' + feature.key;

  return (
    <div className="feature-models__row">
      <label className="feature-models__name" htmlFor={selectId} data-tooltip={t(feature.summary)}>
        <strong>{t(feature.name)}</strong>
      </label>
      <div className="feature-models__choice">
        <StudioSelect
          id={selectId}
          value={current}
          disabled={disabled}
          onValueChange={(selectedValue) => onChange(parseAssignmentValue(selectedValue))}
        >
          <StudioOption value="">{emptyLabel}</StudioOption>
          {feature.followsDefault ? (
            <StudioOption value={OFF_OPTION}>{t('不使用')}</StudioOption>
          ) : null}
          {assigned && assigned !== 'off' && !listed ? (
            <StudioOption value={current} disabled>
              {t('{0} · {1}（不可用）', '{0} · {1} (unavailable)', [
                status.providerName ?? t('已删除的服务商', 'Deleted provider'),
                assigned.model,
              ])}
            </StudioOption>
          ) : null}
          {groups.map((group) => (
            <StudioOptionGroup key={group.providerId} label={group.providerName}>
              {group.options.map((option) => (
                <StudioOption key={option.value} value={option.value}>
                  {group.providerName + ' · ' + option.label}
                </StudioOption>
              ))}
            </StudioOptionGroup>
          ))}
        </StudioSelect>
      </div>
      <div className="feature-models__status" aria-live="polite">
        {saving ? (
          <span className="model-status">
            <LoaderCircle size={14} className="spin" />
            {t('正在保存')}
          </span>
        ) : status.off ? (
          <span className="model-status is-off">
            <Ban size={14} />
            {t('未启用', 'Off')}
          </span>
        ) : status.available ? (
          <span className="model-status is-ready">
            <Check size={14} />
            {t('可用', 'Available')}
          </span>
        ) : (
          <span className="model-status is-missing">
            <AlertTriangle size={14} />
            {t(shortReason(status.reason, feature.name))}
          </span>
        )}
      </div>
    </div>
  );
}

/** Server reasons start with the feature name, which the row already shows. */
function shortReason(reason: string | null, featureName: string): string {
  if (!reason) return '未设置';
  const rest = reason.startsWith(featureName) ? reason.slice(featureName.length) : reason;
  return rest.replace(/^[；，、\s]+/u, '') || reason;
}
