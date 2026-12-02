import { StudioSelect, StudioOption } from '../../components/studio-select';
import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { PlatformSettingsLink } from '../../platform/links';
import { CapabilityGate, useImportCapabilities } from '../../components/capability-gate';
import { AudioLines, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import type {
  LocalSpeechModelId,
  MaterialProcessingOptions,
  TranscriptCapabilities,
  TranslationAcquisitionOptions,
} from '@listening/contracts';
import type { MediaWaveform } from '../../api/http-api';
import { AudioAlignmentEditor, type AlignmentCue } from '../../components/audio-alignment-editor';
import { RecognitionDialogShell } from './recognition-dialog-shell';
import { estimateSpeechDuration } from './transcript-workspace-logic';
import { useLocalSpeechState } from './local-speech-models';
import { AcquisitionTranslation } from './acquisition-translation';
import type { SpeechInput } from './speech-input';
import './speech-step.css';

type SpeechConfiguration = TranscriptCapabilities['speech'];
type SpeechEngine = 'small.en' | 'large-v3-turbo' | 'cloud';

export function SpeechRecognitionDialog({
  materialId,
  hasRevision,
  durationMs,
  audioUrl,
  loadWaveform,
  speech,
  processingOptions,
  onClose,
  onStart,
  onStartLocal,
  onTaskCreated,
}: {
  materialId: string;
  /** A transcript exists: the new one can keep its translations. */
  hasRevision: boolean;
  durationMs: number;
  audioUrl: string | null;
  loadWaveform?: (signal: AbortSignal) => Promise<MediaWaveform>;
  speech: SpeechConfiguration | null | undefined;
  processingOptions: Pick<MaterialProcessingOptions, 'splitOnCommas' | 'maxSentenceWords'>;
  onClose: () => void;
  onStart: (input: SpeechInput) => Promise<string>;
  onStartLocal: (input: SpeechInput & { modelId: LocalSpeechModelId }) => Promise<string>;
  onTaskCreated: (taskId: string) => void;
}) {
  const t = useCopy();
  const localSpeech = useLocalSpeechState();
  const { capabilities, refresh } = useImportCapabilities();
  const [engine, setEngine] = useState<SpeechEngine>('small.en');
  const [language, setLanguage] = useState<'auto' | 'en' | 'zh'>('en');
  const [startText, setStartText] = useState('0');
  const [endText, setEndText] = useState(String(durationMs / 1000));
  const [chunkSeconds, setChunkSeconds] = useState(120);
  const [splitOnCommas, setSplitOnCommas] = useState(processingOptions.splitOnCommas);
  const [maxSentenceWordsText, setMaxSentenceWordsText] = useState(
    String(processingOptions.maxSentenceWords),
  );
  const [translation, setTranslation] = useState<TranslationAcquisitionOptions | null>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const startSeconds = Number(startText);
  const endSeconds = Number(endText);
  const rangeError =
    !Number.isFinite(startSeconds) ||
    !Number.isFinite(endSeconds) ||
    startSeconds < 0 ||
    endSeconds <= startSeconds ||
    Math.round(endSeconds * 1000) > durationMs
      ? '请检查转写起止时间，范围不能超出音频。'
      : '';
  const maxSentenceWords = Number(maxSentenceWordsText);
  const segmentationError =
    !Number.isInteger(maxSentenceWords) || maxSentenceWords < 1 || maxSentenceWords > 200
      ? '最长句词数需为 1–200 的整数。'
      : '';
  const selectedDurationMs = Math.max(
    0,
    Math.round(endSeconds * 1000) - Math.round(startSeconds * 1000),
  );
  const selectedModel =
    engine === 'cloud' ? null : localSpeech.settings?.models.find((model) => model.id === engine);
  const localRuntimeReady =
    localSpeech.settings?.runtime.configured ??
    speech?.local?.configured ??
    speech?.localConfigured ??
    false;
  const localModelReady = selectedModel?.state === 'ready';
  const cloudConfigured = speech?.configured === true;
  const localEngineSelected = engine !== 'cloud';
  const estimatedMs = estimateSpeechDuration(
    selectedDurationMs,
    engine === 'cloud'
      ? (speech?.secondsPerAudioSecond ?? null)
      : (selectedModel?.secondsPerAudioSecond ?? null),
  );
  const configured = engine === 'cloud' ? cloudConfigured : localRuntimeReady && localModelReady;
  const asr = capabilities?.find((view) => view.id === 'local-asr');
  const asrDependencies = asr?.dependencies.filter(
    (value) => !['small.en', 'large-v3-turbo'].includes(value.id) || value.id === engine,
  );
  const asrGate =
    asr && asrDependencies
      ? {
          ...asr,
          dependencies: asrDependencies,
          status:
            asrDependencies.find((value) => value.status !== 'ready')?.status ?? ('ready' as const),
        }
      : undefined;
  const lackingSmall =
    !localRuntimeReady ||
    localSpeech.settings?.models.find((model) => model.id === 'small.en')?.state !== 'ready';
  const lackingLarge =
    !localRuntimeReady ||
    localSpeech.settings?.models.find((model) => model.id === 'large-v3-turbo')?.state !== 'ready';
  const canSubmit =
    configured && !submitting && !rangeError && !segmentationError && translation !== null;
  const cost =
    engine === 'cloud' && speech?.pricePerMinuteCny != null
      ? t('费用约 ¥{0}', 'Estimated cost ¥{0}', [
          ((selectedDurationMs / 60_000) * speech.pricePerMinuteCny).toFixed(2),
        ])
      : engine === 'cloud'
        ? t('费用以语音服务提供商为准')
        : t('本机处理 · 不上传音频');
  const rangeCue: AlignmentCue = {
    id: 'speech-range',
    text: t('语音转写范围'),
    startMs: Number.isFinite(startSeconds) ? Math.max(0, Math.round(startSeconds * 1000)) : null,
    endMs: Number.isFinite(endSeconds) ? Math.min(durationMs, Math.round(endSeconds * 1000)) : null,
    excluded: false,
  };

  async function submit(): Promise<void> {
    if (!canSubmit) return;
    setSubmitting(true);
    setError('');
    try {
      const input: SpeechInput = {
        ...translation,
        language,
        chunkSeconds,
        startMs: Math.round(startSeconds * 1000),
        endMs: Math.round(endSeconds * 1000),
        splitOnCommas,
        maxSentenceWords,
      };
      const taskId =
        engine === 'cloud'
          ? await onStart(input)
          : await onStartLocal({ ...input, modelId: engine });
      if (taskId) onTaskCreated(taskId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法开始语音转写。');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <RecognitionDialogShell
      title={t('语音转写')}
      onClose={onClose}
      footer={
        <>
          <span className="speech-step__estimate">
            {estimatedMs === null
              ? t('预计耗时待测')
              : t('预计约 {0}', undefined, [formatDuration(estimatedMs)])}{' '}
            · {cost}
          </span>
          <button type="button" className="button button--quiet" onClick={onClose}>
            {t('关闭')}
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {submitting ? <LoaderCircle className="spin" size={16} /> : <AudioLines size={16} />}
            {t('开始转写')}
          </button>
        </>
      }
    >
      <div className="speech-step" aria-label={t('语音转写设置')}>
        <div className="speech-step__workspace">
          <section className="speech-step__waveform" aria-label={t('音频范围预览')}>
            <AudioAlignmentEditor
              variant="range"
              audioUrl={audioUrl}
              loadWaveform={loadWaveform}
              segments={[rangeCue]}
              activeSegmentId={rangeCue.id}
              disabled={submitting}
              onSelect={() => undefined}
              onChange={(_id, range) => {
                if (range.startMs !== null) setStartText((range.startMs / 1000).toFixed(1));
                if (range.endMs !== null) setEndText((range.endMs / 1000).toFixed(1));
              }}
              onCompleteAndNext={() => undefined}
            />
          </section>
          <div className="speech-step__settings">
            <fieldset className="speech-step__control">
              <legend>{t('引擎')}</legend>
              <div className="speech-step__engine">
                <label
                  className={
                    (engine === 'small.en' ? 'is-selected' : '') +
                    (lackingSmall ? ' acquisition-option--gated' : '')
                  }
                >
                  <input
                    type="radio"
                    name="speech-engine"
                    value="small.en"
                    checked={engine === 'small.en'}
                    aria-disabled={lackingSmall || undefined}
                    onChange={() => {
                      setEngine('small.en');
                      if (language === 'zh') setLanguage('en');
                    }}
                  />
                  <span>{t('本地 · small.en（推荐）')}</span>
                </label>
                <label
                  className={
                    (engine === 'large-v3-turbo' ? 'is-selected' : '') +
                    (lackingLarge ? ' acquisition-option--gated' : '')
                  }
                >
                  <input
                    type="radio"
                    name="speech-engine"
                    value="large-v3-turbo"
                    checked={engine === 'large-v3-turbo'}
                    aria-disabled={lackingLarge || undefined}
                    onChange={() => setEngine('large-v3-turbo')}
                  />
                  <span>{t('本地 · large-v3-turbo（更准，更慢）')}</span>
                </label>
                <label className={engine === 'cloud' ? 'is-selected' : ''}>
                  <input
                    type="radio"
                    name="speech-engine"
                    value="cloud"
                    checked={engine === 'cloud'}
                    aria-disabled={!cloudConfigured || undefined}
                    onChange={() => setEngine('cloud')}
                  />
                  <span>
                    {t('云端 · ')}
                    {cloudConfigured ? speech?.model || t('语音服务') : t('未配置')}
                  </span>
                </label>
              </div>
            </fieldset>
            {localEngineSelected && !configured ? (
              <CapabilityGate
                capability={asrGate}
                onRefresh={() => {
                  refresh();
                  void localSpeech.refresh();
                }}
              />
            ) : null}
            <p className="speech-step__missing" role="status">
              {localEngineSelected ? (
                <>
                  {localSpeech.loading
                    ? t('正在检查本地模型…')
                    : configured
                      ? t('本地模型已就绪')
                      : t('本地模型尚未就绪')}
                  {' · '}
                  <PlatformSettingsLink hash="components">{t('管理本地模型')}</PlatformSettingsLink>
                </>
              ) : (
                <>
                  {speech?.model || t('未配置')}
                  {' · '}
                  <PlatformSettingsLink>{t('更换模型')}</PlatformSettingsLink>
                </>
              )}
              {localEngineSelected && !cloudConfigured ? (
                <>
                  {' · '}
                  <PlatformSettingsLink>{t('配置云端转写')}</PlatformSettingsLink>
                </>
              ) : null}
            </p>

            <label className="speech-step__control speech-step__language">
              <span>{t('语言')}</span>
              <StudioSelect
                value={language}
                onValueChange={(selectedValue) => setLanguage(selectedValue as typeof language)}
              >
                <StudioOption value="en">{t('英语')}</StudioOption>
                <StudioOption value="auto">{t('自动检测')}</StudioOption>
                {engine !== 'small.en' ? <StudioOption value="zh">{t('中文')}</StudioOption> : null}
              </StudioSelect>
            </label>

            <fieldset className="speech-step__control">
              <legend>{t('范围')}</legend>
              <div className="speech-step__range">
                <label>
                  {t('开始（秒）')}
                  <input
                    type="number"
                    min="0"
                    max={durationMs / 1000}
                    step="0.1"
                    value={startText}
                    onChange={(event) => setStartText(event.target.value)}
                  />
                </label>
                <span aria-hidden="true">→</span>
                <label>
                  {t('结束（秒）')}
                  <input
                    type="number"
                    min="1"
                    max={durationMs / 1000}
                    step="0.1"
                    value={endText}
                    onChange={(event) => setEndText(event.target.value)}
                  />
                </label>
                <span>{t('音频共 {0}', undefined, [formatDuration(durationMs)])}</span>
              </div>
              {rangeError ? <small role="alert">{t(rangeError)}</small> : null}
            </fieldset>

            <AcquisitionTranslation
              name="speech-translation-source"
              materialId={materialId}
              hasRevision={hasRevision}
              onChange={setTranslation}
            />

            <details className="speech-step__advanced">
              <StudioSummary>{t('高级设置')}</StudioSummary>
              {engine === 'cloud' ? (
                <label>
                  {t('分段长度（秒）')}
                  <input
                    type="range"
                    min="30"
                    max="120"
                    step="30"
                    value={chunkSeconds}
                    onChange={(event) => setChunkSeconds(Number(event.target.value))}
                  />
                  <output>{t('{0} 秒', undefined, [chunkSeconds])}</output>
                </label>
              ) : null}
              <label>
                <input
                  type="checkbox"
                  checked={splitOnCommas}
                  onChange={(event) => setSplitOnCommas(event.target.checked)}
                />
                {t('按逗号辅助分句')}
              </label>
              <label>
                {t('最长句词数')}
                <input
                  type="number"
                  min="1"
                  max="200"
                  step="1"
                  value={maxSentenceWordsText}
                  disabled={!splitOnCommas}
                  onChange={(event) => setMaxSentenceWordsText(event.target.value)}
                />
              </label>
            </details>
            {segmentationError ? (
              <p className="speech-step__missing" role="alert">
                {t(segmentationError)}
              </p>
            ) : null}
            {localEngineSelected && !localSpeech.loading && localSpeech.error ? (
              <p className="speech-step__missing" role="alert">
                {t('{0} 请检查本地服务连接后重试。', undefined, [t(localSpeech.error)])}
              </p>
            ) : null}
            {error ? (
              <p className="inline-error" role="alert">
                {t(error)}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </RecognitionDialogShell>
  );
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? minutes + ' 分 ' + (seconds % 60) + ' 秒' : seconds + ' 秒';
}
