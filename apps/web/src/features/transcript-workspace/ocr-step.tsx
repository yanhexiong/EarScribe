import { useLanguage } from '../../i18n/context';
import { Check, LoaderCircle, ScanSearch } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  SubtitleOcrEngineKind,
  SubtitleOcrPreviewFrame,
  SubtitleOcrTaskInput,
  TaskDetail,
  TranscriptCapabilities,
  TranslationAcquisitionOptions,
  VideoSourceView,
} from '@listening/contracts';
import {
  BackendPendingError,
  subtitleOcrApi,
  type SubtitleLineFilter,
  type SubtitleRegion,
} from '../../api/proposed';
import {
  boundaryPaddingInput,
  defaultBoundaryPadding,
  maxBoundaryPaddingMs,
} from '../../lib/ocr-evidence';
import { RecognitionDialogShell } from './recognition-dialog-shell';
import { formatOcrEstimate, sameSubtitleRegion, sampleTimes, selectedOcrRange } from './ocr-logic';
import { estimateOcrDuration } from './transcript-workspace-logic';
import { OcrFrameStage } from './ocr-frame-stage';
import { OcrSampleCheck } from './ocr-sample-check';
import { defaultSubtitleRegion, type RegionPreset } from './ocr-region-presets';
import { OcrInlinePreview } from './ocr-inline-preview';
import { OcrSettingsPanel } from './ocr-settings-panel';
import { AcquisitionTranslation } from './acquisition-translation';
import { useOcrRegion } from './use-ocr-region';
import './ocr-step.css';

type PreviewOrigin = 'automatic' | 'manual' | 'sample';
type PreviewContext = { engine: SubtitleOcrEngineKind; atMs: number; region: SubtitleRegion };

export interface OcrRecognitionDialogProps {
  materialId: string;
  revisionId: string | null;
  sourceUrl: string | null;
  source: VideoSourceView | null;
  initialRegion?: SubtitleRegion | null;
  onClose: () => void;
  beforeStart?: () => Promise<string | null>;
  onStarted: (task: TaskDetail) => void;
}

export function OcrRecognitionDialog({
  materialId,
  revisionId,
  sourceUrl,
  source,
  initialRegion,
  onClose,
  beforeStart,
  onStarted,
}: OcrRecognitionDialogProps) {
  const { locale, t } = useLanguage();
  const [capabilities, setCapabilities] = useState<TranscriptCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const [engine, setEngine] = useState<SubtitleOcrEngineKind>('local_bilingual');
  const [lineMode, setLineMode] = useState<'bilingual' | 'english' | 'all'>('bilingual');
  const [translation, setTranslation] = useState<TranslationAcquisitionOptions | null>({});
  const [wholeMaterial, setWholeMaterial] = useState(true);
  const [startText, setStartText] = useState('0.0');
  const [endText, setEndText] = useState('');
  const [region, setRegion] = useState<SubtitleRegion>(defaultSubtitleRegion);
  const [currentMs, setCurrentMs] = useState(0);
  const [sampleFps, setSampleFps] = useState<2 | 4 | 8>(4);
  const [segmentation, setSegmentation] = useState<'sentence' | 'cue'>('sentence');
  const [timing, setTiming] = useState<'align' | 'subtitle'>('align');
  const [paddingStart, setPaddingStart] = useState(String(defaultBoundaryPadding.startMs));
  const [paddingEnd, setPaddingEnd] = useState(String(defaultBoundaryPadding.endMs));
  const [detecting, setDetecting] = useState(false);
  const [detectWarnings, setDetectWarnings] = useState<string[]>([]);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewElapsed, setPreviewElapsed] = useState(0);
  const [previewWarnings, setPreviewWarnings] = useState<string[]>([]);
  const [previewOrigin, setPreviewOrigin] = useState<PreviewOrigin | null>(null);
  const [previewStartedAt, setPreviewStartedAt] = useState<number | null>(null);
  const [currentPreview, setCurrentPreview] = useState<SubtitleOcrPreviewFrame | null>(null);
  const [currentPreviewContext, setCurrentPreviewContext] = useState<PreviewContext | null>(null);
  const [frameError, setFrameError] = useState(false);
  const [samplePreviewFrames, setSamplePreviewFrames] = useState<SubtitleOcrPreviewFrame[]>([]);
  const [checkingSamples, setCheckingSamples] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState(true);
  const [selectedPreset, setSelectedPreset] = useState<RegionPreset | null>('bottom-bilingual');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const regionEdited = useRef(false);
  const {
    stageRef,
    dragAction,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onNudgeRegion,
  } = useOcrRegion(region, setRegion, () => {
    regionEdited.current = true;
    detectControllerRef.current?.abort();
    setDetecting(false);
    setSelectedPreset(null);
  });
  const requestRef = useRef(0);
  const activePreviewRef = useRef<AbortController | null>(null);
  const detectControllerRef = useRef<AbortController | null>(null);
  const durationMs = source?.durationMs ?? 0;
  const localAvailable = Boolean(capabilities?.ocr.local.configured);
  const apiAvailable = Boolean(capabilities?.ocr.api.configured);
  const lineFilter: SubtitleLineFilter = lineMode === 'all' ? 'all' : 'english';
  const selectedRange = selectedOcrRange(wholeMaterial, startText, endText, durationMs);
  const boundaryPadding = boundaryPaddingInput(paddingStart, paddingEnd);
  const paddingError =
    timing === 'align' && boundaryPadding === null
      ? t(
          '句首/句尾保护需为 0–{0} 的整数毫秒。',
          'Use whole milliseconds from 0 to {0} for boundary padding.',
          [maxBoundaryPaddingMs],
        )
      : '';
  const measured =
    capabilities?.ocr.performance?.engine === engine ? capabilities.ocr.performance : null;
  const estimateRangeMs =
    selectedRange?.startMs != null && selectedRange.endMs != null
      ? selectedRange.endMs - selectedRange.startMs
      : durationMs;
  const estimateMilliseconds = estimateOcrDuration(estimateRangeMs, measured, sampleFps);
  const estimateSeconds =
    estimateMilliseconds === null ? null : Math.ceil(estimateMilliseconds / 1000);
  const estimateText = formatOcrEstimate(
    estimateSeconds,
    engine === 'api' ? '视觉 API' : '本地 CPU',
    locale,
  );
  const aspect = source?.width && source.height ? source.width / source.height : 16 / 9;
  const lastFrameMs = Math.max(0, durationMs - 1);
  const frameStartMs = Math.min(selectedRange?.startMs ?? 0, lastFrameMs);
  const frameEndExclusiveMs = Math.min(selectedRange?.endMs ?? durationMs, durationMs);
  const frameEndMs = Math.max(frameStartMs, frameEndExclusiveMs - 1);
  const atMs = Math.min(Math.max(frameStartMs, currentMs), frameEndMs);
  const regionValid = region.right - region.left >= 0.1 && region.bottom - region.top >= 0.03;
  const currentSampleTimes = sampleTimes(frameStartMs, frameEndMs, 6);
  const currentPreviewIsCurrent = Boolean(
    currentPreview &&
    currentPreviewContext &&
    currentPreviewContext.engine === engine &&
    currentPreviewContext.atMs === atMs &&
    sameSubtitleRegion(currentPreviewContext.region, region),
  );
  const selectedFrameIndex = currentSampleTimes.length
    ? currentSampleTimes.reduce(
        (closest, time, index) =>
          Math.abs(time - atMs) < Math.abs(currentSampleTimes[closest]! - atMs) ? index : closest,
        0,
      )
    : -1;
  const refreshCapabilities = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setCapabilities(await subtitleOcrApi.getTranscriptCapabilities(materialId, signal));
        setCapabilitiesError('');
      } catch (reason) {
        if (signal?.aborted) return;
        setCapabilitiesError(
          reason instanceof BackendPendingError
            ? 'OCR 引擎状态尚不可用。'
            : reason instanceof Error
              ? reason.message
              : '无法读取识别引擎状态。',
        );
      }
    },
    [materialId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refreshCapabilities(controller.signal);
    return () => controller.abort();
  }, [refreshCapabilities]);

  useEffect(() => {
    if (wholeMaterial || !Number.isFinite(durationMs)) return;
    setEndText((durationMs / 1000).toFixed(1));
  }, [durationMs, wholeMaterial]);

  useEffect(() => {
    if (initialRegion && !regionEdited.current) {
      setRegion((current) =>
        sameSubtitleRegion(current, initialRegion) ? current : initialRegion,
      );
      setSelectedPreset('auto');
    }
  }, [initialRegion]);

  useEffect(() => {
    const startedAt = previewStartedAt;
    if (!previewBusy || startedAt === null) return;
    const updateElapsed = () => setPreviewElapsed(Math.floor((Date.now() - startedAt) / 1000));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [previewBusy, previewStartedAt]);

  useEffect(() => {
    return () => {
      requestRef.current += 1;
      activePreviewRef.current?.abort();
      detectControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setFrameError(false);
  }, [atMs]);

  useEffect(() => {
    activePreviewRef.current?.abort();
    activePreviewRef.current = null;
    setPreviewStartedAt(null);
    requestRef.current += 1;
    setPreviewBusy(false);
  }, [atMs, engine, lineMode, region]);

  useEffect(() => {
    setSamplePreviewFrames([]);
  }, [engine, region]);

  const requestPreview = useCallback(
    async (
      timestampsMs: number[],
      selectedEngine: SubtitleOcrEngineKind,
      origin: PreviewOrigin,
    ) => {
      activePreviewRef.current?.abort();
      const controller = new AbortController();
      activePreviewRef.current = controller;
      const requestId = ++requestRef.current;
      setPreviewStartedAt(Date.now());
      setPreviewElapsed(0);
      setPreviewBusy(true);
      setPreviewWarnings([]);
      setPreviewOrigin(origin);
      try {
        const result = await subtitleOcrApi.preview(
          materialId,
          {
            engine: selectedEngine,
            region,
            lineFilter: 'all',
            timestampsMs,
          },
          controller.signal,
        );
        if (controller.signal.aborted || requestId !== requestRef.current) return;
        if (timestampsMs.length === 1) {
          const frame = result.frames[0] ?? null;
          setCurrentPreview(frame);
          setCurrentPreviewContext(
            frame ? { engine: selectedEngine, atMs: frame.atMs, region: { ...region } } : null,
          );
        } else setSamplePreviewFrames(result.frames);
        setPreviewWarnings(result.warnings);
      } catch (reason) {
        if (controller.signal.aborted || requestId !== requestRef.current) return;
        setPreviewWarnings([
          reason instanceof Error ? reason.message : '试识别失败，请调整字幕选区后重试。',
        ]);
        if (selectedEngine !== 'api' && !localAvailable) await refreshCapabilities();
      } finally {
        if (requestId === requestRef.current) {
          activePreviewRef.current = null;
          setPreviewStartedAt(null);
          setPreviewBusy(false);
        }
      }
    },
    [localAvailable, materialId, refreshCapabilities, region],
  );

  useEffect(() => {
    if (
      engine === 'api' ||
      !localAvailable ||
      !source ||
      source.status !== 'ready' ||
      durationMs <= 0
    )
      return;
    if (!selectedRange) return;
    const controller = new AbortController();
    activePreviewRef.current?.abort();
    activePreviewRef.current = controller;
    const requestId = ++requestRef.current;
    setPreviewBusy(true);
    setPreviewOrigin('automatic');
    setPreviewWarnings([]);
    const timer = window.setTimeout(async () => {
      setPreviewStartedAt(Date.now());
      setPreviewElapsed(0);
      try {
        const result = await subtitleOcrApi.preview(
          materialId,
          {
            engine,
            region,
            lineFilter: 'all',
            timestampsMs: [atMs],
          },
          controller.signal,
        );
        if (controller.signal.aborted || requestId !== requestRef.current) return;
        const frame = result.frames[0] ?? null;
        setCurrentPreview(frame);
        setCurrentPreviewContext(
          frame ? { engine, atMs: frame.atMs, region: { ...region } } : null,
        );
        if (result.warnings.length) setPreviewWarnings(result.warnings);
      } catch (reason) {
        if (!controller.signal.aborted && requestId === requestRef.current)
          setPreviewWarnings([reason instanceof Error ? reason.message : '自动试识别失败。']);
      } finally {
        if (requestId === requestRef.current) {
          activePreviewRef.current = null;
          setPreviewStartedAt(null);
          setPreviewBusy(false);
        }
      }
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (requestId === requestRef.current) requestRef.current += 1;
    };
  }, [
    atMs,
    durationMs,
    engine,
    localAvailable,
    materialId,
    region,
    selectedRange?.endMs,
    selectedRange?.startMs,
    source?.status,
  ]);

  async function detectRegion() {
    if (engine === 'api' || !localAvailable) return;
    regionEdited.current = true;
    detectControllerRef.current?.abort();
    const controller = new AbortController();
    detectControllerRef.current = controller;
    setDetecting(true);
    setDetectWarnings([]);
    try {
      const result = await subtitleOcrApi.detectRegion(materialId, engine, controller.signal);
      controller.signal.throwIfAborted();
      if (result.region) {
        setRegion(result.region);
        setSelectedPreset('auto');
        setDetectWarnings([
          `自动检测覆盖 ${result.sampledFrames} 帧（${result.framesWithText} 帧有文字），置信度 ${Math.round(result.confidence * 100)}%。`,
          ...result.warnings,
        ]);
      } else {
        setDetectWarnings(
          result.warnings.length ? result.warnings : ['没有找到稳定的字幕区域，请手动框选。'],
        );
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setDetectWarnings([
          reason instanceof Error ? reason.message : '自动检测失败，请手动框选。',
        ]);
    } finally {
      if (detectControllerRef.current === controller) {
        detectControllerRef.current = null;
        setDetecting(false);
      }
    }
  }

  async function inspectSamples() {
    if (!source || source.status !== 'ready') return;
    setCheckingSamples(true);
    setSamplesOpen(true);
    try {
      await requestPreview(currentSampleTimes, engine, 'sample');
    } finally {
      setCheckingSamples(false);
    }
  }

  function cancelPreview() {
    activePreviewRef.current?.abort();
    activePreviewRef.current = null;
    setPreviewStartedAt(null);
    requestRef.current += 1;
    setPreviewBusy(false);
    setPreviewWarnings(['试识别已取消。']);
  }

  async function startOcr() {
    if (!source || source.status !== 'ready' || !selectedRange || paddingError || starting) return;
    if (!translation) return;
    if (engine === 'api' && !apiAvailable) return;
    if (engine !== 'api' && !localAvailable) return;
    setStarting(true);
    setStartError('');
    const taskInput: SubtitleOcrTaskInput = {
      engine,
      materialId,
      baseRevisionId: revisionId,
      region,
      lineFilter,
      sampleFps,
      rangeStartMs: selectedRange.startMs,
      rangeEndMs: selectedRange.endMs,
      segmentation,
      timing,
      // A separate translation source replaces the Chinese lines of the picture (FE-55).
      chineseAsTranslation: lineMode === 'bilingual' && !translation.translation,
      ...translation,
      ...(timing === 'align' && boundaryPadding ? { boundaryPadding } : {}),
    };
    try {
      if (beforeStart) taskInput.baseRevisionId = await beforeStart();
      onStarted(await subtitleOcrApi.start(taskInput));
    } catch (reason) {
      setStartError(reason instanceof Error ? reason.message : '无法创建字幕识别任务。');
      setStarting(false);
    }
  }

  function selectEngine(value: SubtitleOcrEngineKind) {
    setEngine(value);
    setCurrentPreview(null);
    setCurrentPreviewContext(null);
    setSamplePreviewFrames([]);
    setPreviewWarnings([]);
  }

  const ocrReady = engine === 'api' ? apiAvailable : localAvailable;
  const frameWidth = source?.width || 16;
  const frameHeight = source?.height || 9;
  return (
    <RecognitionDialogShell
      title={t('识别画面字幕')}
      onClose={onClose}
      footer={
        <div className="transcript-ocr-dialog__footer">
          <div className="transcript-ocr-dialog__estimate" aria-live="polite">
            <span>{t('画面识别预计耗时')}</span>
            <strong>{estimateText}</strong>
            <small>
              {engine === 'api'
                ? t('画面会发送给已选视觉服务')
                : t('只在本机识别画面 · 不上传画面')}
              {timing === 'align' ? t(' · 音频定位另需时间') : ''}
            </small>
          </div>
          <button
            type="button"
            className="button button--quiet"
            disabled={starting}
            onClick={onClose}
          >
            {t('取消')}
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={
              starting ||
              previewBusy ||
              !ocrReady ||
              !selectedRange ||
              !regionValid ||
              Boolean(paddingError) ||
              source?.status !== 'ready' ||
              !translation
            }
            onClick={() => void startOcr()}
          >
            {starting ? <LoaderCircle className="spin" size={16} /> : <ScanSearch size={16} />}
            {t('开始识别')}
          </button>
        </div>
      }
    >
      <div className="transcript-ocr-dialog" data-has-source-url={Boolean(sourceUrl)}>
        <div className="transcript-ocr-dialog__preview-column">
          {source?.status === 'ready' ? (
            <>
              <OcrFrameStage
                materialId={materialId}
                atMs={atMs}
                startMs={frameStartMs}
                endMs={Math.max(frameStartMs, frameEndMs)}
                width={frameWidth}
                height={frameHeight}
                region={region}
                frameError={frameError}
                dragAction={dragAction}
                timeDisabled={!selectedRange || durationMs <= 0}
                stageRef={stageRef}
                onTimeChange={setCurrentMs}
                onFrameError={() => setFrameError(true)}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                onNudgeRegion={onNudgeRegion}
              />
              <OcrSampleCheck
                materialId={materialId}
                times={currentSampleTimes}
                selectedIndex={selectedFrameIndex}
                frames={samplePreviewFrames}
                engine={engine}
                apiAvailable={apiAvailable}
                localAvailable={localAvailable}
                busy={previewBusy}
                checking={checkingSamples}
                open={samplesOpen}
                onToggle={setSamplesOpen}
                onSelect={setCurrentMs}
                onCheck={() => void inspectSamples()}
              />
            </>
          ) : (
            <div className="transcript-ocr-dialog__no-video" role="status">
              <ScanSearch size={24} />
              <span>
                {source?.reason ?? t('需要视频画面才能识别字幕。可返回获取文稿并下载画面。')}
              </span>
            </div>
          )}
        </div>

        <OcrSettingsPanel
          capabilities={capabilities}
          onRuntimeInstalled={() => void refreshCapabilities()}
          capabilitiesError={capabilitiesError}
          engine={engine}
          localAvailable={localAvailable}
          apiAvailable={apiAvailable}
          lineMode={lineMode}
          wholeMaterial={wholeMaterial}
          durationMs={durationMs}
          startText={startText}
          endText={endText}
          sampleFps={sampleFps}
          segmentation={segmentation}
          timing={timing}
          paddingStart={paddingStart}
          paddingEnd={paddingEnd}
          paddingError={paddingError}
          detecting={detecting}
          detectDisabled={detecting || engine === 'api' || !localAvailable}
          selectedPreset={selectedPreset}
          detectWarning={detectWarnings.map((warning) => t(warning)).join(t('；', ' · '))}
          startError={startError}
          onEngineChange={selectEngine}
          onLineModeChange={setLineMode}
          onWholeMaterialChange={(whole) => {
            setWholeMaterial(whole);
            if (!whole) setCurrentMs((Number(startText) || 0) * 1000);
          }}
          onStartTextChange={(value) => {
            setStartText(value);
            const next = Number(value) * 1000;
            if (Number.isFinite(next) && next > currentMs) setCurrentMs(next);
          }}
          onEndTextChange={setEndText}
          onSampleFpsChange={setSampleFps}
          onSegmentationChange={setSegmentation}
          onTimingChange={setTiming}
          onPaddingStartChange={setPaddingStart}
          onPaddingEndChange={setPaddingEnd}
          onPresetSelect={(preset, nextRegion) => {
            regionEdited.current = true;
            detectControllerRef.current?.abort();
            setDetecting(false);
            setRegion(nextRegion);
            setSelectedPreset(preset);
          }}
          onDetect={() => void detectRegion()}
        >
          <OcrInlinePreview
            engine={engine}
            localAvailable={localAvailable}
            apiAvailable={apiAvailable}
            lineMode={lineMode}
            busy={previewBusy}
            elapsed={previewElapsed}
            current={currentPreview}
            isCurrent={currentPreviewIsCurrent}
            origin={previewOrigin}
            error={previewWarnings.map((warning) => t(warning)).join(t('；', ' · '))}
            onCancel={cancelPreview}
            onApiPreview={() => void requestPreview([atMs], 'api', 'manual')}
          />
          <AcquisitionTranslation
            name="ocr-translation-source"
            materialId={materialId}
            hasRevision={Boolean(revisionId)}
            exclude={['ocr']}
            sourceNote={
              lineMode === 'bilingual'
                ? '画面里的中文行不再写入译文，译文改用这里选的来源。'
                : undefined
            }
            onChange={setTranslation}
          />
        </OcrSettingsPanel>
      </div>
    </RecognitionDialogShell>
  );
}
