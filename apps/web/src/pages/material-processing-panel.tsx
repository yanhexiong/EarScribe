import { StudioSummary } from '../components/studio-summary';
import { useCopy } from '../i18n/context';
import type { useMaterialProcessingOptions } from '../components/material-processing-options';
import type { MaterialDetail } from '@listening/contracts';
import type { SpeechInput } from '../features/transcript-workspace/speech-input';
import { LoaderCircle, Settings2 } from 'lucide-react';
import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Link } from 'react-router-dom';
import { AudioRegionEditor } from '../components/audio-region-editor';
import { CapabilityGate, useImportCapabilities } from '../components/capability-gate';
import { ComponentDependency, useOptionalFeatures } from '../components/component-dependencies';
import {
  AudioProcessingFields,
  SentenceProcessingFields,
  defaultAudioProcessingConfig,
  processingOptionsError,
} from '../components/material-processing-options';
interface ViewProps {
  processingSettingsOpen: boolean;
  error: string;
  processing: ReturnType<typeof useMaterialProcessingOptions>;
  setProcessingPreview: Dispatch<SetStateAction<{ text: string; metadata?: unknown }[] | null>>;
  busy: boolean;
  recognitionBusy: boolean;
  processingBusy: boolean;
  detail: MaterialDetail;
  alignOrTranscribe: (forceTranscribe?: boolean, speechInput?: SpeechInput) => Promise<string>;
  hasSourceText: boolean;
  previewBusy: boolean;
  previewProcessing: () => Promise<void>;
  processWithRules: () => Promise<void>;
  processingPreview: { text: string; metadata?: unknown }[] | null;
  materialId: string;
}
export function MaterialProcessingPanel({
  processingSettingsOpen,
  error,
  processing,
  setProcessingPreview,
  busy,
  recognitionBusy,
  processingBusy,
  detail,
  alignOrTranscribe,
  hasSourceText,
  previewBusy,
  previewProcessing,
  processWithRules,
  processingPreview,
  materialId,
}: ViewProps) {
  const t = useCopy();
  const processingError = processingOptionsError(processing.value);
  const { capabilities, refresh: refreshCapabilities } = useImportCapabilities();
  const [featureRevision, setFeatureRevision] = useState(0);
  const features = useOptionalFeatures(featureRevision);
  const requirements = useRef<HTMLDivElement>(null);
  const media = capabilities?.find(({ id }) => id === 'local-media');
  const alignment = capabilities?.find(({ id }) => id === 'english-ctc');
  const noMedia = media ? media.status !== 'ready' : features?.ffmpegAvailable === false;
  const noAlignment = alignment?.status !== 'ready' && features?.localAlignmentAvailable === false;
  const ctcUnavailable = Boolean(alignment && alignment.status !== 'ready');
  const dependency = noMedia ? media : alignment;

  function refreshRequirements() {
    refreshCapabilities();
    setFeatureRevision((previous) => previous + 1);
  }
  return (
    <section className="material-processing-panel" aria-label={t('文字稿转听力素材')}>
      {processingSettingsOpen && error ? <p role="alert">{t(error)}</p> : null}
      <div className="section-heading">
        <span>{t('句子粒度、静音与清洗规则')}</span>
        <Link className="text-link" to="/settings#text-processing">
          {t('管理默认分句与清洗规则')}
        </Link>
      </div>
      <p>
        {t(
          '先设置本次的句子粒度，再清洗分句或匹配音频。处理后生成新的待校对版本；确认原文与时间后，再选词制作练习。',
        )}
      </p>
      {processing.error ? (
        <div role="alert">
          {t(processing.error)}{' '}
          <button className="text-link" onClick={processing.retry}>
            {t('重试读取设置')}
          </button>
        </div>
      ) : !processing.value ? (
        <p>{t('正在读取本材料处理设置…')}</p>
      ) : (
        <>
          <SentenceProcessingFields
            value={processing.value}
            onChange={(value) => {
              processing.setValue(value);
              setProcessingPreview(null);
            }}
            disabled={busy || recognitionBusy || processingBusy}
          />
          {detail.material.mediaId ? (
            <details>
              <StudioSummary>{t('音频对齐时的静音处理')}</StudioSummary>
              <AudioProcessingFields
                value={processing.value.audio ?? defaultAudioProcessingConfig}
                onChange={(audio) => processing.setValue({ ...processing.value!, audio })}
                disabled={busy || recognitionBusy || processingBusy}
              />
            </details>
          ) : null}
          {processingError ? <p role="alert">{t(processingError)}</p> : null}
        </>
      )}
      <div className="material-processing-panel__actions">
        <button
          className="button button--outline"
          onClick={() => {
            if (noMedia || noAlignment) {
              requirements.current?.focus();
              return;
            }
            void alignOrTranscribe(false).catch(() => undefined);
          }}
          disabled={
            !detail.material.mediaId ||
            !hasSourceText ||
            busy ||
            recognitionBusy ||
            processingBusy ||
            !processing.value ||
            Boolean(processingError)
          }
        >
          {t('按已有原文对齐音频')}
        </button>
        <button
          className="button button--quiet"
          disabled={
            recognitionBusy ||
            !hasSourceText ||
            !processing.value ||
            previewBusy ||
            Boolean(processingError)
          }
          onClick={() => void previewProcessing()}
        >
          {previewBusy ? t('正在预览…') : t('预览本次分句')}
        </button>
        <button
          className="button button--outline"
          onClick={() => void processWithRules()}
          disabled={
            busy ||
            processingBusy ||
            recognitionBusy ||
            !hasSourceText ||
            !processing.value ||
            Boolean(processingError)
          }
        >
          {processingBusy ? <LoaderCircle className="spin" size={16} /> : <Settings2 size={16} />}
          {processingBusy ? t('正在按规则处理…') : t('按规则清洗与切分')}
        </button>
      </div>
      {detail.material.mediaId && (noMedia || noAlignment || ctcUnavailable) ? (
        <div
          ref={requirements}
          tabIndex={-1}
          role="group"
          aria-label={t('音频对齐要求', 'Audio alignment requirements')}
        >
          {!noMedia && noAlignment ? (
            <p>
              {t(
                '可安装英文 CTC 模型或 DTW 备用组件，也可以手动打轴。',
                'Install the English CTC model or the DTW fallback, or set timings manually.',
              )}
            </p>
          ) : null}
          {!noMedia && !noAlignment && ctcUnavailable && features?.localAlignmentAvailable ? (
            <p>
              {t(
                '英文 CTC 暂不可用，自动对齐可以使用 DTW。',
                'Automatic alignment can use DTW while English CTC is unavailable.',
              )}
            </p>
          ) : null}
          {dependency ? (
            <CapabilityGate
              capability={dependency}
              buttonLabel={
                noMedia
                  ? t('安装媒体处理工具', 'Install media tools')
                  : t('配置英文 CTC 对齐', 'Set up English CTC alignment')
              }
              onRefresh={refreshRequirements}
            />
          ) : (
            <ComponentDependency>
              {noMedia
                ? t('音频对齐需先下载媒体处理工具（FFmpeg）。')
                : t('音频对齐需先下载英文 CTC 模型或 DTW 备用组件。')}
            </ComponentDependency>
          )}
        </div>
      ) : null}
      {processingPreview ? (
        <div>
          <p>
            {t('预览 · {0} 个正文片段（尚未保存）', undefined, [
              processingPreview.filter((segment) => !segment.metadata).length,
            ])}
          </p>
          <ol className="material-processing-preview">
            {processingPreview.map((segment, index) => (
              <li key={index}>
                {segment.metadata ? t('元数据：') : ''}
                {segment.text}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <p>{t('这些参数只用于本次材料处理。开场内容按设置中的清洗规则处理，音频对齐按原文定位。')}</p>
      {detail.material.mediaId && detail.material.durationMs ? (
        <AudioRegionEditor
          materialId={materialId}
          mediaId={detail.material.mediaId}
          durationMs={detail.material.durationMs}
        />
      ) : null}
    </section>
  );
}
