import { useCopy } from '../../i18n/context';
import { AudioLines, Captions } from 'lucide-react';
import type { TranscriptCapabilities, VideoCaptionProbeResult } from '@listening/contracts';
import { Link } from 'react-router-dom';
import { formatDuration } from '../../lib/format';
import { ExistingTextOption } from './acquisition-existing-text';
import { CapabilityGate, useImportCapabilities } from '../../components/capability-gate';
import type { AcquisitionChoice } from './acquisition-recommendation';

export function AcquisitionSourceOptions({
  materialId,
  sourceUrl,
  choice,
  recommendation,
  captionProbe,
  capabilities,
  capabilitiesLoading,
  capabilitiesError,
  localOcr,
  speech,
  estimate,
  hasAudio,
  isReadyToOcr,
  onChoice,
  onCaptionProbe,
  onImportText,
  onAttachAudio,
}: {
  materialId: string;
  sourceUrl: string | null;
  choice: AcquisitionChoice;
  recommendation: AcquisitionChoice | null;
  captionProbe: VideoCaptionProbeResult | null;
  capabilities: TranscriptCapabilities | null;
  capabilitiesLoading: boolean;
  capabilitiesError: string;
  localOcr: TranscriptCapabilities['ocr']['local'] | undefined;
  speech: TranscriptCapabilities['speech'] | undefined;
  estimate: number | null;
  hasAudio: boolean;
  isReadyToOcr: boolean;
  onChoice: (choice: AcquisitionChoice) => void;
  onCaptionProbe: (result: VideoCaptionProbeResult) => void;
  onImportText: () => void;
  onAttachAudio?: () => void;
}) {
  const t = useCopy();
  const { capabilities: componentViews, refresh } = useImportCapabilities();
  const ocrGate = componentViews?.find((view) => view.id === 'subtitle-ocr');
  const localSpeechGate = componentViews?.find((view) => view.id === 'local-asr');
  const ocrBlocked = Boolean(
    ocrGate && ocrGate.status !== 'ready' && !capabilities?.ocr.api.configured,
  );
  const speechBlocked = Boolean(
    localSpeechGate && localSpeechGate.status !== 'ready' && !speech?.configured,
  );
  return (
    <>
      <fieldset className="transcript-acquisition__choices" aria-label={t('选择文稿来源')}>
        <label
          className={
            (choice === 'ocr' ? 'is-selected' : '') +
            (ocrBlocked ? ' acquisition-option--gated' : '')
          }
        >
          <input
            type="radio"
            name={'transcript-source-' + materialId}
            value="ocr"
            checked={choice === 'ocr'}
            aria-disabled={ocrBlocked || undefined}
            onChange={() => onChoice('ocr')}
          />
          <Captions size={18} aria-hidden="true" />
          <span className="transcript-acquisition__choice-copy">
            <strong>
              {t('识别画面字幕')}
              {ocrBlocked ? (
                <span className="capability-gate__status">{t('需安装组件', 'Setup required')}</span>
              ) : null}
              {recommendation === 'ocr' ? (
                <span className="transcript-acquisition__recommended">{t('推荐')}</span>
              ) : null}
            </strong>
            <small>
              {t('本地 CPU · 不上传画面 ·')}{' '}
              {capabilitiesLoading
                ? t('正在读取引擎状态')
                : localOcr?.configured
                  ? estimate === null
                    ? t('预计时间待测')
                    : t('预计约 {0}', undefined, [formatDuration(estimate)])
                  : capabilities?.ocr.api.configured
                    ? t('未配置 · 可改用视觉 API（上传画面并可能产生费用）')
                    : t('未配置 · 去设置')}
            </small>
          </span>
        </label>
        <label
          className={
            (choice === 'speech' ? 'is-selected' : '') +
            (speechBlocked ? ' acquisition-option--gated' : '')
          }
        >
          <input
            type="radio"
            name={'transcript-source-' + materialId}
            value="speech"
            checked={choice === 'speech'}
            aria-disabled={speechBlocked || undefined}
            onChange={() => onChoice('speech')}
          />
          <AudioLines size={18} aria-hidden="true" />
          <span className="transcript-acquisition__choice-copy">
            <strong>
              {t('语音转写')}
              {speechBlocked ? (
                <span className="capability-gate__status">{t('需安装组件', 'Setup required')}</span>
              ) : null}
              {recommendation === 'speech' ? (
                <span className="transcript-acquisition__recommended">{t('推荐')}</span>
              ) : null}
            </strong>
            <small>
              {capabilitiesLoading
                ? t('正在读取引擎状态')
                : speech?.local?.configured || speech?.localConfigured
                  ? t('本地 CPU · small.en（推荐）')
                  : t(speech?.local?.reason || '本地语音环境需配置')}
              {speech?.configured ? t(' · 云端已配置') : t(' · 无需云端密钥')}
            </small>
          </span>
        </label>
        <ExistingTextOption
          materialId={materialId}
          sourceUrl={sourceUrl}
          selected={choice === 'existing-text'}
          recommended={recommendation === 'existing-text'}
          captionProbe={captionProbe}
          onSelect={() => onChoice('existing-text')}
          onCaptionProbe={onCaptionProbe}
          onImport={onImportText}
        />
      </fieldset>

      {choice === 'ocr' && ocrBlocked ? (
        <CapabilityGate capability={ocrGate} onRefresh={refresh} />
      ) : null}
      {choice === 'speech' && speechBlocked ? (
        <CapabilityGate capability={localSpeechGate} onRefresh={refresh} />
      ) : null}

      {(choice === 'speech' && !hasAudio) ||
      (choice === 'ocr' &&
        (!isReadyToOcr || (!localOcr?.configured && !capabilities?.ocr.api.configured))) ? (
        <p className="transcript-acquisition__configuration" role="status">
          {capabilitiesLoading
            ? t('正在读取引擎状态…')
            : capabilitiesError
              ? t(capabilitiesError)
              : choice === 'speech'
                ? t('尚未导入音频。')
                : !isReadyToOcr
                  ? t('字幕轨检查只检查平台字幕；识别画面字幕前，请先准备视频画面。')
                  : t(localOcr?.reason || '本地 OCR 与视觉 API 都未配置。')}
          {choice === 'speech' && !hasAudio ? (
            <button
              type="button"
              className="button button--outline button--small"
              disabled={!onAttachAudio}
              onClick={onAttachAudio}
            >
              {t('导入音频文件')}
            </button>
          ) : !ocrGate && !localOcr?.configured && !capabilities?.ocr.api.configured ? (
            <>
              {' '}
              <Link to="/settings#components">{t('安装本地字幕 OCR')}</Link>
            </>
          ) : null}
        </p>
      ) : null}
    </>
  );
}
