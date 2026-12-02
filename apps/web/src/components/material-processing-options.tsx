import { StudioSelect, StudioOption } from './studio-select';
import { useCopy } from '../i18n/context';
import { useCallback, useEffect, useState } from 'react';
import type { AudioProcessingConfig, MaterialProcessingOptions } from '@listening/contracts';
import { defaultAudioProcessingConfig } from '@listening/contracts';
import { processingRequest } from '../api/processing';
import './material-processing-options.css';

export function useMaterialProcessingOptions(
  materialId: string,
  revisionId?: string | null,
  enabled = true,
) {
  const [value, setValue] = useState<MaterialProcessingOptions | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setValue(null);
    setError('');
    void processingRequest<MaterialProcessingOptions>(
      `/materials/${encodeURIComponent(materialId)}/processing-options` +
        (revisionId ? `?revision=${encodeURIComponent(revisionId)}` : ''),
      { signal: controller.signal },
    )
      .then((next) => {
        if (!controller.signal.aborted) setValue(next);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : '无法读取材料处理设置');
      });
    return () => controller.abort();
  }, [materialId, revisionId, enabled, refresh]);
  const retry = useCallback(() => setRefresh((n) => n + 1), []);
  return { value, setValue, error, retry };
}

export function processingOptionsError(value: MaterialProcessingOptions | null): string {
  if (!value) return '请等材料处理设置读取完成。';
  if (
    !Number.isInteger(value.maxSentenceWords) ||
    value.maxSentenceWords < 1 ||
    value.maxSentenceWords > 200
  )
    return '长句阈值需要是 1 到 200 之间的整数。';
  const audio = value.audio;
  if (
    audio &&
    (!Number.isInteger(audio.minSilenceMs) ||
      audio.minSilenceMs < 1000 ||
      audio.minSilenceMs > 60000 ||
      !Number.isFinite(audio.noiseDb) ||
      audio.noiseDb < -80 ||
      audio.noiseDb > -10 ||
      !Number.isInteger(audio.paddingMs) ||
      audio.paddingMs < 0 ||
      audio.paddingMs > 1000 ||
      audio.paddingMs * 2 >= audio.minSilenceMs)
  )
    return '请检查静音时长、音量阈值与边界保留时间。';
  return '';
}

export function SentenceProcessingFields({
  value,
  onChange,
  disabled = false,
}: {
  value: MaterialProcessingOptions;
  onChange: (value: MaterialProcessingOptions) => void;
  disabled?: boolean;
}) {
  const t = useCopy();
  return (
    <fieldset className="material-processing-fields" disabled={disabled}>
      <legend>{t('句子切分')}</legend>
      <p>{t('先按句号等句尾分句；超过阈值的长句才在逗号处细分。')}</p>
      <div className="material-processing-fields__grid">
        <label className="material-processing-fields__toggle">
          <input
            type="checkbox"
            checked={value.splitOnCommas}
            onChange={(event) => onChange({ ...value, splitOnCommas: event.target.checked })}
          />
          <span>{t('长句按逗号细分')}</span>
        </label>
        <label className="material-processing-fields__field">
          <span>{t('长句阈值（词）')}</span>
          <input
            type="number"
            min="1"
            max="200"
            step="1"
            value={Number.isFinite(value.maxSentenceWords) ? value.maxSentenceWords : ''}
            disabled={!value.splitOnCommas}
            onChange={(event) =>
              onChange({ ...value, maxSentenceWords: event.target.valueAsNumber })
            }
          />
        </label>
      </div>
    </fieldset>
  );
}

export function AudioProcessingFields({
  value,
  onChange,
  disabled = false,
  legend,
}: {
  value: AudioProcessingConfig;
  onChange: (value: AudioProcessingConfig) => void;
  disabled?: boolean;
  legend?: string;
}) {
  const t = useCopy();
  return (
    <fieldset className="material-processing-fields" disabled={disabled}>
      <legend>{legend ?? t('本次静音检测')}</legend>
      <label className="material-processing-fields__toggle">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
        />
        <span>{t('检测长静音')}</span>
      </label>
      <div className="material-processing-fields__grid">
        <label className="material-processing-fields__field">
          <span>{t('最短静音（秒）')}</span>
          <input
            type="number"
            min="1"
            max="60"
            step="0.1"
            value={Number.isFinite(value.minSilenceMs) ? value.minSilenceMs / 1000 : ''}
            disabled={!value.enabled}
            onChange={(event) =>
              onChange({ ...value, minSilenceMs: event.target.valueAsNumber * 1000 })
            }
          />
        </label>
        <label className="material-processing-fields__field">
          <span>{t('静音音量阈值（dB）')}</span>
          <input
            type="number"
            min="-80"
            max="-10"
            step="1"
            value={Number.isFinite(value.noiseDb) ? value.noiseDb : ''}
            disabled={!value.enabled}
            onChange={(event) => onChange({ ...value, noiseDb: event.target.valueAsNumber })}
          />
        </label>
        <label className="material-processing-fields__field">
          <span>{t('边界保留（毫秒）')}</span>
          <input
            type="number"
            min="0"
            max="1000"
            step="50"
            value={Number.isFinite(value.paddingMs) ? value.paddingMs : ''}
            disabled={!value.enabled}
            onChange={(event) => onChange({ ...value, paddingMs: event.target.valueAsNumber })}
          />
        </label>
        <label className="material-processing-fields__field">
          <span>{t('检测后的播放方式')}</span>
          <StudioSelect
            value={value.defaultAction}
            disabled={!value.enabled}
            onValueChange={(selectedValue) =>
              onChange({ ...value, defaultAction: selectedValue as 'skip' | 'keep' })
            }
          >
            <StudioOption value="skip">{t('连续播放时跳过')}</StudioOption>
            <StudioOption value="keep">{t('保留播放')}</StudioOption>
          </StudioSelect>
        </label>
      </div>
      <p>{t('只标记播放区间，原音频和时间戳保持完整；有声音的旁白可在材料页手动标记。')}</p>
    </fieldset>
  );
}

export { defaultAudioProcessingConfig };
