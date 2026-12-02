import { StudioSummary } from '../../components/studio-summary';
import { useLanguage } from '../../i18n/context';
import { createPortal } from 'react-dom';
import { ArrowRight, AudioLines, Captions, FileText } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type {
  MaterialProcessingOptions,
  SubtitleRegionDetection,
  TaskDetail,
  TaskSummary,
  TranscriptCapabilities,
  VideoCaptionProbeResult,
} from '@listening/contracts';
import { Link } from 'react-router-dom';
import type { MediaWaveform } from '../../api/http-api';
import type { VideoSourceView } from '../../api/proposed';
import { useApi } from '../../api/context';
import { ComponentDependency, useMediaTools } from '../../components/component-dependencies';
import { BackendPendingError, subtitleOcrApi } from '../../api/proposed';
import { VideoCaptionProbe } from '../../components/video-caption-probe';
import { formatDuration } from '../../lib/format';
import { AcquisitionStatus } from './acquisition-status';
import { AcquisitionSourceOptions } from './acquisition-source-options';
import { TaskBanner } from './task-banner';
import { OcrResultDetails } from './ocr-result-details';
import { AcquiredTranslationDetails } from './acquisition-translation';
import { translationFields, type SpeechInput } from './speech-input';
import { SubtitleVideoSourcePanel } from './video-source-panel';
import { recommendAcquisition, type AcquisitionChoice } from './acquisition-recommendation';
import { estimateOcrDuration, transcriptTaskResultText } from './transcript-workspace-logic';
import { latestCompletedTranscriptTask } from './transcript-task-recovery';
import { useMaterialTasks, useTask } from './use-task';
import './transcript-acquisition.css';

const OcrRecognitionDialog = lazy(() =>
  import('./ocr-step').then((module) => ({ default: module.OcrRecognitionDialog })),
);
const SpeechRecognitionDialog = lazy(() =>
  import('./speech-step').then((module) => ({ default: module.SpeechRecognitionDialog })),
);

type TaskKind = 'ocr' | 'speech';
type TrackedTranscriptTask = { id: string; kind: TaskKind; materialId: string };
const transcriptTasksByMaterial = new Map<string, TrackedTranscriptTask>();
const dismissedTranscriptTasks = new Map<string, string>();
const resultDismissalKey = (materialId: string) =>
  'listening.transcript-task-result-dismissed:' + materialId;

function dismissedTranscriptTaskId(materialId: string): string | null {
  const inMemory = dismissedTranscriptTasks.get(materialId) ?? null;
  try {
    return window.sessionStorage.getItem(resultDismissalKey(materialId)) ?? inMemory;
  } catch {
    return inMemory;
  }
}

function rememberDismissedTranscriptTask(materialId: string, taskId: string): void {
  dismissedTranscriptTasks.set(materialId, taskId);
  try {
    window.sessionStorage.setItem(resultDismissalKey(materialId), taskId);
  } catch {
    // The in-memory entry still prevents immediate redisplay.
  }
}

export function TranscriptAcquisition({
  materialId,
  bannerTarget,
  revisionId,
  sourceUrl,
  mediaId,
  durationMs,
  audioUrl,
  loadWaveform,
  hasVideoAsset,
  hasTranscript,
  disabled = false,
  onCaptionProbe,
  onImportText,
  onAttachAudio,
  processingOptions,
  onStartSpeech,
  beforeStartOcr,
  onTaskCreated,
  onTaskSettled,
}: {
  materialId: string;
  bannerTarget?: HTMLElement | null;
  revisionId: string | null;
  sourceUrl: string | null;
  mediaId: string | null;
  durationMs: number | null;
  audioUrl: string | null;
  loadWaveform?: (signal: AbortSignal) => Promise<MediaWaveform>;
  hasVideoAsset?: boolean;
  hasTranscript: boolean;
  disabled?: boolean;
  onCaptionProbe?: (result: VideoCaptionProbeResult) => void;
  onImportText: () => void;
  onAttachAudio?: () => void;
  processingOptions: Pick<MaterialProcessingOptions, 'splitOnCommas' | 'maxSentenceWords'>;
  onStartSpeech: (input: SpeechInput) => Promise<string>;
  beforeStartOcr?: () => Promise<string | null>;
  onTaskCreated?: (taskId: string, kind: TaskKind) => void;
  onTaskSettled?: (taskId: string, kind: TaskKind, task: TaskSummary | null) => void;
}) {
  const { locale, t } = useLanguage();
  const api = useApi();
  const mediaUnavailable = useMediaTools() === false;
  const [captionProbe, setCaptionProbe] = useState<VideoCaptionProbeResult | null>(null);
  const [choiceOverride, setChoiceOverride] = useState<AcquisitionChoice | null>(null);
  const [speechOpen, setSpeechOpen] = useState(false);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [videoSource, setVideoSource] = useState<VideoSourceView | null>(null);
  const [capabilities, setCapabilities] = useState<TranscriptCapabilities | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(true);
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const [imageDetection, setImageDetection] = useState<SubtitleRegionDetection | null>(null);
  const [detectionError, setDetectionError] = useState('');
  const [detectionStatus, setDetectionStatus] = useState<
    'idle' | 'checking' | 'done' | 'failed' | 'cancelled'
  >('idle');
  const [detectionElapsed, setDetectionElapsed] = useState(0);
  const [detectionRetry, setDetectionRetry] = useState(0);
  const [detectionStartedAt, setDetectionStartedAt] = useState<number | null>(null);
  const [activeTask, setActiveTask] = useState<TrackedTranscriptTask | null>(
    () => transcriptTasksByMaterial.get(materialId) ?? null,
  );
  const [pendingOcrOpen, setPendingOcrOpen] = useState(false);
  const [ocrOpenError, setOcrOpenError] = useState('');
  const menuRef = useRef<HTMLDetailsElement>(null);
  const detectionController = useRef<AbortController | null>(null);
  const taskState = useTask(activeTask?.id);
  const materialTaskList = useMaterialTasks(materialId);
  const settledTaskId = useRef(transcriptTasksByMaterial.get(materialId)?.id ?? '');
  const hasVideo = hasVideoAsset ?? Boolean(sourceUrl || videoSource?.status === 'ready');
  const hasAudio = Boolean(mediaId && durationMs);
  const sourceMatchesMaterial = videoSource?.materialId === materialId;
  const currentImageDetection = sourceMatchesMaterial ? imageDetection : null;
  const hasImageSubtitles = currentImageDetection ? currentImageDetection.framesWithText > 0 : null;
  const recommendation = useMemo(
    () =>
      recommendAcquisition({ hasAudio, hasVideo, hasTranscript, hasImageSubtitles, captionProbe }),
    [captionProbe, hasAudio, hasImageSubtitles, hasTranscript, hasVideo],
  );
  const choice = choiceOverride ?? recommendation ?? (hasAudio ? 'speech' : 'existing-text');
  const localOcr = capabilities?.ocr.local;
  const speech = capabilities?.speech;
  const estimate = estimateOcrDuration(durationMs, capabilities?.ocr.performance ?? null);
  const shouldShowVideoSource = hasVideo || choice === 'ocr';
  const isReadyToOcr = sourceMatchesMaterial && videoSource?.status === 'ready';
  const videoSummary = [
    sourceMatchesMaterial && videoSource?.width && videoSource.height
      ? `${videoSource.width}×${videoSource.height}`
      : '',
    durationMs ? formatDuration(durationMs) : '',
    sourceUrl ? t('视频来源') : '',
  ]
    .filter(Boolean)
    .join(' · ');

  useEffect(() => {
    const controller = new AbortController();
    setCapabilitiesLoading(true);
    setCapabilitiesError('');
    void subtitleOcrApi
      .getTranscriptCapabilities(materialId, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setCapabilities(next);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setCapabilitiesError(
          reason instanceof BackendPendingError
            ? '识别引擎状态尚不可用。'
            : reason instanceof Error
              ? reason.message
              : '无法读取识别引擎状态。',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setCapabilitiesLoading(false);
      });
    return () => controller.abort();
  }, [materialId]);

  useEffect(() => {
    const trackedTask = transcriptTasksByMaterial.get(materialId) ?? null;
    setVideoSource(null);
    setCapabilities(null);
    setOcrOpen(false);
    setPendingOcrOpen(false);
    setImageDetection(null);
    setDetectionError('');
    setDetectionStatus('idle');
    settledTaskId.current = trackedTask?.id ?? '';
    setActiveTask(trackedTask);
    setCaptionProbe(null);
    setChoiceOverride(null);
  }, [materialId]);

  useEffect(() => {
    if (
      !pendingOcrOpen ||
      !isReadyToOcr ||
      capabilitiesLoading ||
      (!hasTranscript &&
        localOcr?.configured &&
        !['done', 'failed', 'cancelled'].includes(detectionStatus))
    )
      return;
    setPendingOcrOpen(false);
    setOcrOpenError('');
    if (menuRef.current) menuRef.current.open = false;
    setOcrOpen(true);
  }, [
    capabilitiesLoading,
    detectionStatus,
    hasTranscript,
    isReadyToOcr,
    localOcr?.configured,
    pendingOcrOpen,
  ]);

  useEffect(() => {
    if (mediaUnavailable || !isReadyToOcr || !localOcr?.configured || hasTranscript) return;
    const controller = new AbortController();
    detectionController.current = controller;
    setImageDetection(null);
    setDetectionError('');
    setDetectionStatus('checking');
    setDetectionElapsed(0);
    setDetectionStartedAt(Date.now());
    void subtitleOcrApi
      .detectRegion(materialId, 'local_bilingual', controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setImageDetection(result);
        setDetectionStatus('done');
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setDetectionError(
          reason instanceof Error && /[\u3400-\u9fff]/.test(reason.message)
            ? reason.message
            : '自动检测失败，请检查本地 OCR 设置后重试。',
        );
        setDetectionStatus('failed');
      })
      .finally(() => {
        if (detectionController.current === controller) detectionController.current = null;
        if (!controller.signal.aborted) setDetectionStartedAt(null);
      });
    return () => {
      controller.abort();
      if (detectionController.current === controller) detectionController.current = null;
    };
  }, [
    hasTranscript,
    isReadyToOcr,
    localOcr?.configured,
    materialId,
    detectionRetry,
    mediaUnavailable,
  ]);

  useEffect(() => {
    if (detectionStatus !== 'checking' || detectionStartedAt === null) return;
    const update = () => setDetectionElapsed(Math.floor((Date.now() - detectionStartedAt) / 1000));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [detectionStartedAt, detectionStatus]);

  useEffect(() => {
    if (activeTask || materialTaskList.loading) return;
    const task = materialTaskList.tasks.find(
      (candidate) =>
        ['queued', 'running'].includes(candidate.status) &&
        (candidate.type === 'subtitle_ocr' ||
          candidate.type === 'local_transcribe' ||
          (candidate.type === 'align' && candidate.inputSummary.transcribe === true)),
    );
    if (task) {
      const recovered: TrackedTranscriptTask = {
        id: task.id,
        kind: task.type === 'subtitle_ocr' ? 'ocr' : 'speech',
        materialId,
      };
      transcriptTasksByMaterial.set(materialId, recovered);
      setActiveTask(recovered);
      return;
    }

    const completed = latestCompletedTranscriptTask(
      materialTaskList.tasks,
      materialId,
      revisionId,
      dismissedTranscriptTaskId(materialId),
    );
    if (!completed) return;
    const recovered: TrackedTranscriptTask = {
      id: completed.id,
      kind: completed.type === 'subtitle_ocr' ? 'ocr' : 'speech',
      materialId,
    };
    settledTaskId.current = completed.id;
    transcriptTasksByMaterial.set(materialId, recovered);
    setActiveTask(recovered);
  }, [activeTask, materialId, materialTaskList.loading, materialTaskList.tasks, revisionId]);

  useEffect(() => {
    const task = taskState.task;
    if (
      !activeTask ||
      activeTask.materialId !== materialId ||
      !task ||
      !['succeeded', 'needs_review', 'failed', 'cancelled'].includes(task.status) ||
      settledTaskId.current === task.id
    )
      return;
    settledTaskId.current = task.id;
    onTaskSettled?.(activeTask.id, activeTask.kind, task);
  }, [activeTask, materialId, onTaskSettled, taskState.task]);

  function started(taskId: string, kind: TaskKind): void {
    settledTaskId.current = '';
    if (menuRef.current) menuRef.current.open = false;
    setActiveTask({ id: taskId, kind, materialId });
    transcriptTasksByMaterial.set(materialId, { id: taskId, kind, materialId });
    setOcrOpenError('');
    onTaskCreated?.(taskId, kind);
  }

  function openOcr(): void {
    if (mediaUnavailable) return;
    if (!isReadyToOcr) {
      setChoiceOverride('ocr');
      setPendingOcrOpen(true);
      setOcrOpenError('请下载或选择视频画面；准备完成后会自动打开识别设置。');
      return;
    }
    setPendingOcrOpen(false);
    setOcrOpenError('');
    if (menuRef.current) menuRef.current.open = false;
    setOcrOpen(true);
  }

  function cancelImageDetection(): void {
    detectionController.current?.abort();
    detectionController.current = null;
    setDetectionStartedAt(null);
    setDetectionStatus('cancelled');
  }

  function openSpeech(): void {
    if (mediaUnavailable) return;
    if (!hasAudio || durationMs === null) {
      setOcrOpenError('请先在处理设置中导入音频。');
      return;
    }
    setOcrOpenError('');
    if (menuRef.current) menuRef.current.open = false;
    setSpeechOpen(true);
  }

  function importTranscript(): void {
    if (menuRef.current) menuRef.current.open = false;
    onImportText();
  }

  async function startLocalSpeech(
    input: SpeechInput & { modelId: import('@listening/contracts').LocalSpeechModelId },
  ): Promise<string> {
    let baseRevisionId: string | undefined;
    if (revisionId) {
      if (!beforeStartOcr) throw new Error('当前文稿无法保存，请刷新页面后再试。');
      const savedRevisionId = await beforeStartOcr();
      if (!savedRevisionId) throw new Error('当前文稿修改尚未保存，请先保存草稿后再开始语音转写。');
      baseRevisionId = savedRevisionId;
    }
    const result = await api.transcribeMaterialLocally(materialId, {
      ...(baseRevisionId ? { baseRevisionId } : {}),
      modelId: input.modelId,
      startMs: input.startMs,
      endMs: input.endMs,
      language: input.language,
      ...translationFields(input),
      processingOptions: {
        splitOnCommas: input.splitOnCommas,
        maxSentenceWords: input.maxSentenceWords,
      },
    });
    return result.jobId;
  }

  const imageDetectionSummary = hasVideo
    ? detectionStatus === 'checking'
      ? `正在分析视频画面字幕，已等待 ${detectionElapsed} 秒。`
      : detectionStatus === 'done' && currentImageDetection
        ? currentImageDetection.framesWithText > 0
          ? `抽样 ${currentImageDetection.sampledFrames} 帧中有 ${currentImageDetection.framesWithText} 帧检测到文字。`
          : `抽样 ${currentImageDetection.sampledFrames} 帧未检测到字幕文字，不代表整条视频没有内嵌字幕。`
        : detectionStatus === 'failed'
          ? detectionError
          : detectionStatus === 'cancelled'
            ? '画面字幕检测已取消。'
            : localOcr?.configured
              ? '准备检查视频画面中的字幕…'
              : '本地 OCR 未配置，无法自动检查画面字幕。'
    : '';

  const videoSourcePanel = (
    <div hidden={!shouldShowVideoSource}>
      <SubtitleVideoSourcePanel
        bannerTarget={bannerTarget}
        key={materialId}
        materialId={materialId}
        sourceUrl={sourceUrl}
        disabled={disabled}
        onReady={setVideoSource}
      />
    </div>
  );

  function continueAcquisition(): void {
    if (choice === 'ocr') {
      openOcr();
      return;
    }
    if (choice === 'speech') {
      setSpeechOpen(true);
      return;
    }
    onImportText();
  }

  const taskBanner = activeTask ? (
    <>
      <TaskBanner
        taskId={activeTask.id}
        title={activeTask.kind === 'ocr' ? t('画面字幕识别') : t('语音转写')}
        successText={(task) => transcriptTaskResultText(task, locale)}
        resultHref={
          typeof taskState.task?.outputSummary?.fields?.revisionId === 'string'
            ? '/materials/' +
              materialId +
              '/edit?step=transcript&revision=' +
              encodeURIComponent(taskState.task.outputSummary.fields.revisionId)
            : undefined
        }
        failureAction={
          activeTask.kind === 'speech' ? (
            <>
              <Link to="/settings#models">{t('检查语音模型设置')}</Link>
              <button
                type="button"
                className="button button--outline button--small"
                onClick={() => {
                  if (menuRef.current) menuRef.current.open = true;
                  setChoiceOverride('ocr');
                  openOcr();
                }}
              >
                {t('改用画面字幕识别')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button button--outline button--small"
              onClick={() => {
                if (menuRef.current) menuRef.current.open = true;
                setChoiceOverride('ocr');
                openOcr();
              }}
            >
              {t('重新设置识别')}
            </button>
          )
        }
        onDismiss={() => {
          rememberDismissedTranscriptTask(materialId, activeTask.id);
          transcriptTasksByMaterial.delete(materialId);
          setActiveTask(null);
        }}
        details={
          taskState.task ? (
            <>
              {activeTask.kind === 'ocr' ? <OcrResultDetails task={taskState.task} /> : null}
              <AcquiredTranslationDetails task={taskState.task} />
            </>
          ) : null
        }
      />
    </>
  ) : null;

  return (
    <section className={hasTranscript ? 'transcript-acquisition-menu' : 'transcript-acquisition'}>
      {mediaUnavailable ? (
        <ComponentDependency>
          {t('语音转写、视频抽帧和服务器波形需先下载媒体处理工具（FFmpeg）。')}
        </ComponentDependency>
      ) : null}
      {hasTranscript ? (
        <details ref={menuRef} className="transcript-acquisition-menu__details">
          <StudioSummary className="button button--quiet">{t('获取文稿')}</StudioSummary>
          <div className="transcript-acquisition-menu__panel">
            <button
              type="button"
              className="transcript-acquisition-menu__option"
              disabled={mediaUnavailable}
              onClick={() => {
                setChoiceOverride('ocr');
                openOcr();
              }}
            >
              <Captions size={17} aria-hidden="true" />
              <span>
                <strong>{t('重新识别画面字幕')}</strong>
                <small>
                  {localOcr?.configured
                    ? estimate === null
                      ? t('本地 CPU · 不上传画面 · 预计时间待测')
                      : t('本地 CPU · 不上传画面 · 预计约 {0}', undefined, [
                          formatDuration(estimate),
                        ])
                    : t('未配置 · 去设置或改用视觉 API')}
                </small>
              </span>
            </button>
            <button
              type="button"
              className="transcript-acquisition-menu__option"
              disabled={mediaUnavailable}
              onClick={openSpeech}
            >
              <AudioLines size={17} aria-hidden="true" />
              <span>
                <strong>{t('重新语音转写')}</strong>
                <small>
                  {speech?.local?.configured || speech?.localConfigured
                    ? t('本地 · small.en（推荐）')
                    : t(speech?.local?.reason || '本地语音环境需配置')}
                  {speech?.configured ? t(' · 云端已配置') : t(' · 无需云端密钥')}
                </small>
              </span>
            </button>
            <div className="transcript-acquisition-menu__import">
              <button
                type="button"
                className="transcript-acquisition-menu__option"
                onClick={importTranscript}
              >
                <FileText size={17} aria-hidden="true" />
                <span>
                  <strong>{t('导入原文或字幕')}</strong>
                  <small>{t('粘贴文字或导入 SRT/VTT，生成新版本')}</small>
                </span>
              </button>
              {sourceUrl ? (
                <VideoCaptionProbe
                  url={sourceUrl}
                  language="en"
                  onResult={(result) => {
                    setCaptionProbe(result);
                    onCaptionProbe?.(result);
                  }}
                />
              ) : null}
            </div>
            <AcquisitionStatus
              imageText={imageDetectionSummary}
              detectionStatus={detectionStatus}
              onCancelDetection={cancelImageDetection}
              onRetryDetection={() => setDetectionRetry((value) => value + 1)}
            />
            {videoSourcePanel}
            {ocrOpenError ? (
              <p className="transcript-acquisition__configuration" role="alert">
                {t(ocrOpenError)}
              </p>
            ) : null}
          </div>
        </details>
      ) : (
        <>
          <div className="transcript-acquisition__heading">
            <div>
              <h2 id="transcript-acquisition-title">{t('获取文稿')}</h2>
              <p>{videoSummary || t('为材料添加已有文字，或从音频生成待校对文稿。')}</p>
              <AcquisitionStatus
                imageText={imageDetectionSummary}
                detectionStatus={detectionStatus}
                onCancelDetection={cancelImageDetection}
                onRetryDetection={() => setDetectionRetry((value) => value + 1)}
              />
            </div>
          </div>

          <AcquisitionSourceOptions
            materialId={materialId}
            sourceUrl={sourceUrl}
            choice={choice}
            recommendation={recommendation}
            captionProbe={captionProbe}
            capabilities={capabilities}
            capabilitiesLoading={capabilitiesLoading}
            capabilitiesError={capabilitiesError}
            localOcr={localOcr}
            speech={speech}
            estimate={estimate}
            hasAudio={hasAudio}
            isReadyToOcr={isReadyToOcr}
            onChoice={setChoiceOverride}
            onCaptionProbe={(result) => {
              setCaptionProbe(result);
              onCaptionProbe?.(result);
            }}
            onImportText={importTranscript}
            onAttachAudio={mediaUnavailable ? undefined : onAttachAudio}
          />

          {videoSourcePanel}
          {ocrOpenError ? (
            <p className="transcript-acquisition__configuration" role="alert">
              {t(ocrOpenError)}
            </p>
          ) : null}
          <div className="transcript-acquisition__footer">
            <span>{t('识别结果会生成新版本，并进入校对阶段。')}</span>
            <button
              type="button"
              className="button button--primary"
              disabled={
                disabled ||
                (mediaUnavailable && choice !== 'existing-text') ||
                capabilitiesLoading ||
                (choice === 'speech' && !hasAudio) ||
                (choice === 'ocr' && !isReadyToOcr)
              }
              onClick={continueAcquisition}
            >
              {t('继续')}
              <ArrowRight size={16} />
            </button>
          </div>
        </>
      )}

      {taskBanner && bannerTarget
        ? createPortal(taskBanner, bannerTarget)
        : !hasTranscript
          ? taskBanner
          : null}

      {speechOpen && durationMs ? (
        <Suspense fallback={<div role="status">{t('正在载入语音识别设置…')}</div>}>
          <SpeechRecognitionDialog
            materialId={materialId}
            hasRevision={Boolean(revisionId)}
            durationMs={durationMs}
            audioUrl={audioUrl}
            loadWaveform={loadWaveform}
            speech={speech}
            processingOptions={processingOptions}
            onClose={() => setSpeechOpen(false)}
            onStart={onStartSpeech}
            onStartLocal={startLocalSpeech}
            onTaskCreated={(taskId) => {
              started(taskId, 'speech');
              setSpeechOpen(false);
            }}
          />
        </Suspense>
      ) : null}
      {ocrOpen && videoSource ? (
        <Suspense fallback={<div role="status">{t('正在载入画面识别设置…')}</div>}>
          <OcrRecognitionDialog
            materialId={materialId}
            revisionId={revisionId}
            sourceUrl={sourceUrl}
            source={videoSource}
            initialRegion={currentImageDetection?.region ?? null}
            beforeStart={beforeStartOcr}
            onClose={() => setOcrOpen(false)}
            onStarted={(task: TaskDetail) => {
              started(task.id, 'ocr');
              setOcrOpen(false);
            }}
          />
        </Suspense>
      ) : null}
    </section>
  );
}
