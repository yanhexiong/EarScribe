import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  SUBTITLE_KEYFRAME_ALGORITHM,
  SubtitleChangeDetector,
  previewSubtitleOcr,
  subtitleServiceFailure,
  type Job,
  type Runtime,
  type SubtitleOcrEngine,
  type OcrLine,
  type SubtitleRetryEvent,
} from '@listening/runtime';
import type { SubtitleOcrPreviewFrame, SubtitleOcrTaskInput } from '@listening/contracts';
import {
  prepareSubtitleKeyframes,
  type KeyframeEntry,
  type KeyframePlan,
  type PreparedKeyframePlan,
} from './subtitle-keyframe-plan.js';
import { consumeBoundedFrameBatches } from './bounded-frame-batches.js';
import type { AuthoringProgress } from './job-context.js';

export interface SubtitleOcrFrameContext {
  runtime: Runtime;
  job: Job;
  engine: SubtitleOcrEngine;
  taskInput: SubtitleOcrTaskInput;
  materialId: string;
  videoKey: string;
  startMs: number;
  endMs: number;
  stepMs: number;
  totalFrames: number;
  signal: AbortSignal;
  abort(reason: unknown): void;
  active(): void;
  progress: AuthoringProgress;
}

export interface SubtitleOcrFrameStageResult {
  engineKey: string;
  frames: SubtitleOcrPreviewFrame[];
  keyframePlan: KeyframePlan | undefined;
  workTotal: number;
  cropCache: Map<string, OcrLine[]>;
  recognitionWarnings: Set<string>;
  frameBatchSize: number;
  streamKeyframes: boolean;
  frameWorkStartedAt: number;
  keyframeBackpressureMs: number;
  framePipelineMaxQueueDepth: number;
  pipelineObservedWallMs: number;
  recognitionBatchWallMs: number;
  reusedOcrFrameCheckpoint: boolean;
  reusedKeyframePlan: boolean;
}

interface MutableFrameState extends SubtitleOcrFrameStageResult {
  concurrency: 1 | 2;
  visualState: { detector: SubtitleChangeDetector; groupStartMs: number } | undefined;
  lastReportedAt: number;
  scannedFrames: number;
  recognizedThroughIndex: number;
  completedPipelineFrames: number;
  recognitionFailure: unknown;
  retryEvents: Record<string, unknown>[];
}

interface FrameBatchInput {
  offset: number;
  selected: readonly KeyframeEntry[] | undefined;
  maximumFrames: number;
  progressTotal: number;
  onBatchProgress?: (completed: number) => number;
}

export async function recognizeSubtitleFrames(
  context: SubtitleOcrFrameContext,
): Promise<SubtitleOcrFrameStageResult> {
  const {
    runtime,
    job,
    engine,
    taskInput,
    materialId,
    videoKey,
    startMs,
    endMs,
    stepMs,
    totalFrames,
  } = context;
  const frameBatchSize = engine.frameBatchSize ?? 8;
  const frameBatchKey = frameBatchSize === 8 ? '' : ':frame-batch-' + frameBatchSize;
  const engineKey = createHash('sha256')
    .update(
      engine.name +
        (engine.keyframeMaxReuseMs == null ? '' : ':' + engine.keyframeMaxReuseMs) +
        (engine.adaptiveObservations ? ':adaptive-observations-v1' : '') +
        frameBatchKey +
        (engine.cleanupLocalText ? ':local-cleanup-v1' : '') +
        ':' +
        (engine.keyframeThreshold == null
          ? 'all'
          : engine.keyframeThreshold + ':' + SUBTITLE_KEYFRAME_ALGORITHM),
    )
    .digest('hex')
    .slice(0, 16);
  const frameWorkStartedAt = performance.now();
  const streamKeyframes =
    engine.streamKeyframes === true &&
    engine.keyframeThreshold != null &&
    engine.adaptiveObservations !== true;
  if (streamKeyframes)
    context.progress(
      'frames',
      '筛选并识别字幕帧',
      `0 / ${totalFrames} 个采样位置已处理`,
      0,
      totalFrames,
    );
  else if (engine.keyframeThreshold != null)
    context.progress('keyframes', '检测字幕变化', '0 / ' + totalFrames + ' 帧', 0, totalFrames);

  const preparedKeyframes =
    engine.keyframeThreshold == null || streamKeyframes
      ? undefined
      : await prepareSubtitleKeyframes(runtime, job, {
          materialId,
          videoKey,
          start: startMs,
          end: endMs,
          step: stepMs,
          region: taskInput.region,
          width: engine.preferredWidth ?? 960,
          threshold: engine.keyframeThreshold,
          maxReuseMs: engine.keyframeMaxReuseMs,
          adaptiveObservations: engine.adaptiveObservations,
          signal: context.signal,
          progress: (done, count) =>
            context.progress(
              'keyframes',
              '检测字幕变化',
              done + ' / ' + count + ' 帧',
              done,
              count,
            ),
        });
  const keyframePlan = preparedKeyframes?.plan;
  const state: MutableFrameState = {
    engineKey,
    frames: [],
    keyframePlan,
    workTotal: keyframePlan?.entries.length ?? totalFrames,
    cropCache: new Map<string, OcrLine[]>(),
    recognitionWarnings: new Set<string>(
      (runtime.jobs.getCheckpoint(job.id, 'ocrWarnings') as string[] | undefined) ?? [],
    ),
    frameBatchSize,
    streamKeyframes,
    frameWorkStartedAt,
    keyframeBackpressureMs: preparedKeyframes?.backpressureMs ?? 0,
    framePipelineMaxQueueDepth: 0,
    pipelineObservedWallMs: 0,
    recognitionBatchWallMs: 0,
    reusedOcrFrameCheckpoint: false,
    reusedKeyframePlan: preparedKeyframes?.reused ?? false,
    concurrency: !engine.cleanupLocalText && engine.batchConcurrency === 2 ? 2 : 1,
    visualState: engine.cleanupLocalText
      ? { detector: new SubtitleChangeDetector(), groupStartMs: startMs }
      : undefined,
    lastReportedAt: -Infinity,
    scannedFrames: 0,
    recognizedThroughIndex: 0,
    completedPipelineFrames: 0,
    recognitionFailure: undefined,
    retryEvents:
      (runtime.jobs.getCheckpoint(job.id, 'ocrRetries') as Record<string, unknown>[] | undefined) ??
      [],
  };

  await runFrameRecognition(context, state);
  return state;
}

async function runFrameRecognition(
  context: SubtitleOcrFrameContext,
  state: MutableFrameState,
): Promise<void> {
  if (state.streamKeyframes) {
    await runStreamingFrameRecognition(context, state);
    return;
  }
  const { engine, totalFrames } = context;
  await engine.onPlan?.({
    sampledFrames: totalFrames,
    selectedFrames: state.workTotal,
    baseRequests: Math.ceil(state.workTotal / state.frameBatchSize),
  });
  await runSequentialFrameRecognition(context, state);
}

async function runStreamingFrameRecognition(
  context: SubtitleOcrFrameContext,
  state: MutableFrameState,
): Promise<void> {
  const pipelineStartedAt = performance.now();
  const pipeline = await consumeBoundedFrameBatches<
    KeyframeEntry,
    SubtitleOcrPreviewFrame,
    PreparedKeyframePlan
  >({
    batchSize: state.frameBatchSize,
    queueCapacity: state.frameBatchSize * 2,
    produce: (emit) =>
      prepareSubtitleKeyframes(context.runtime, context.job, {
        materialId: context.materialId,
        videoKey: context.videoKey,
        start: context.startMs,
        end: context.endMs,
        step: context.stepMs,
        region: context.taskInput.region,
        width: context.engine.preferredWidth ?? 960,
        threshold: context.engine.keyframeThreshold!,
        maxReuseMs: context.engine.keyframeMaxReuseMs,
        decodeThreads: context.engine.framePipelineCpu?.decodeThreads ?? 1,
        signal: context.signal,
        progress: (done) => {
          state.scannedFrames = done;
          reportPipelineProgress(context, state);
        },
        onEntry: emit,
      }),
    consume: (selected, offset) =>
      processOcrFrameBatch(context, state, {
        offset,
        selected,
        maximumFrames: context.totalFrames,
        progressTotal: context.totalFrames,
      }),
    onProducerError: context.abort,
    onConsumerError: context.abort,
  });
  state.pipelineObservedWallMs = performance.now() - pipelineStartedAt;
  state.keyframePlan = pipeline.plan.plan;
  state.reusedKeyframePlan = pipeline.plan.reused;
  state.keyframeBackpressureMs = pipeline.plan.backpressureMs;
  state.framePipelineMaxQueueDepth = pipeline.maxQueued;
  state.workTotal = state.keyframePlan.entries.length;
  state.frames.push(...pipeline.values);
  state.recognizedThroughIndex = context.totalFrames;
  reportPipelineProgress(context, state, true);
  await context.engine.onPlan?.({
    sampledFrames: context.totalFrames,
    selectedFrames: state.workTotal,
    baseRequests: Math.ceil(state.workTotal / state.frameBatchSize),
  });
}

async function runSequentialFrameRecognition(
  context: SubtitleOcrFrameContext,
  state: MutableFrameState,
): Promise<void> {
  for (
    let groupStart = 0;
    groupStart < state.workTotal;
    groupStart += state.frameBatchSize * state.concurrency
  ) {
    context.active();
    const offsets = Array.from(
      {
        length: Math.min(
          state.concurrency,
          Math.ceil((state.workTotal - groupStart) / state.frameBatchSize),
        ),
      },
      (_, index) => groupStart + index * state.frameBatchSize,
    );
    const completedByBatch = new Map(offsets.map((offset) => [offset, 0]));
    const reportGroupProgress = (offset: number, completed: number) => {
      completedByBatch.set(offset, completed);
      const completedInGroup = [...completedByBatch.values()].reduce(
        (sum, count) => sum + count,
        0,
      );
      return groupStart + completedInGroup;
    };
    const results = await Promise.allSettled(
      offsets.map((offset) =>
        processOcrFrameBatch(context, state, {
          offset,
          selected: state.keyframePlan?.entries.slice(offset, offset + state.frameBatchSize),
          maximumFrames: state.workTotal,
          progressTotal: state.workTotal,
          onBatchProgress: (completed) => reportGroupProgress(offset, completed),
        }),
      ),
    );
    if (results.some((result) => result.status === 'rejected'))
      throw (
        state.recognitionFailure ??
        context.signal.reason ??
        results.find((result) => result.status === 'rejected')?.reason
      );
    for (const result of results)
      if (result.status === 'fulfilled') state.frames.push(...result.value);
  }
}

async function processOcrFrameBatch(
  context: SubtitleOcrFrameContext,
  state: MutableFrameState,
  batch: FrameBatchInput,
): Promise<SubtitleOcrPreviewFrame[]> {
  context.active();
  const selectedCount =
    batch.selected?.length ?? Math.min(state.frameBatchSize, batch.maximumFrames - batch.offset);
  let completed = 0;
  const report = (count: number) => {
    context.active();
    completed = count;
    if (batch.selected && state.streamKeyframes) {
      if (count > 0)
        state.recognizedThroughIndex = Math.max(
          state.recognizedThroughIndex,
          batch.selected[Math.min(count, batch.selected.length) - 1]?.endIndex ?? 0,
        );
      reportPipelineProgress(context, state);
    } else {
      const groupCompleted = batch.onBatchProgress?.(completed);
      reportFrameProgress(
        context,
        state,
        groupCompleted ?? batch.offset + completed,
        batch.progressTotal,
      );
    }
  };

  try {
    const checkpointKey = `ocr-frames-${state.engineKey}-${context.videoKey}-${batch.offset}`;
    const cached = context.runtime.jobs.getCheckpoint(context.job.id, checkpointKey) as
      SubtitleOcrPreviewFrame[] | undefined;
    report(0);
    if (cached) {
      state.reusedOcrFrameCheckpoint = true;
      report(selectedCount);
      return cached;
    }
    const timestampsMs =
      batch.selected?.map((entry) => entry.atMs) ??
      Array.from({ length: selectedCount }, (_, index) =>
        Math.round(context.startMs + (batch.offset + index) * context.stepMs),
      );
    const recognitionStartedAt = performance.now();
    const result = await previewSubtitleOcr(
      context.runtime,
      context.materialId,
      {
        region: context.taskInput.region,
        lineFilter: context.taskInput.lineFilter,
        timestampsMs,
      },
      context.engine,
      context.signal,
      false,
      {
        cache: state.cropCache,
        visualState: state.visualState,
        images: batch.selected
          ? await Promise.all(batch.selected.map((entry) => readFile(entry.filename)))
          : undefined,
        onFrame: report,
        onRetry: (event) => recordSubtitleOcrRetry(context, state, event, batch, completed),
      },
    );
    state.recognitionBatchWallMs += performance.now() - recognitionStartedAt;
    context.active();
    const warningCount = state.recognitionWarnings.size;
    result.warnings.forEach((warning) => state.recognitionWarnings.add(warning));
    if (state.recognitionWarnings.size !== warningCount)
      context.runtime.jobs.checkpoint(
        context.job.id,
        'ocrWarnings',
        [...state.recognitionWarnings],
        context.job.runId,
      );
    const recognizedFrames = result.frames.flatMap((frame, index) => {
      const entry = batch.selected?.[index];
      return entry
        ? Array.from({ length: entry.endIndex - entry.startIndex }, (_, repeat) => ({
            ...frame,
            atMs: Math.round(context.startMs + (entry.startIndex + repeat) * context.stepMs),
            recognitionAtMs: frame.atMs,
            visualGroupStartMs: entry.visualGroupStartMs ?? frame.visualGroupStartMs,
            cropUrl: null,
          }))
        : [{ ...frame, cropUrl: null }];
    });
    context.runtime.jobs.checkpoint(
      context.job.id,
      checkpointKey,
      recognizedFrames,
      context.job.runId,
    );
    report(result.frames.length);
    return recognizedFrames;
  } catch (error) {
    if (!context.signal.aborted && state.recognitionFailure === undefined)
      state.recognitionFailure = error;
    if (!context.signal.aborted) context.abort(error);
    throw error;
  }
}

function recordSubtitleOcrRetry(
  context: SubtitleOcrFrameContext,
  state: MutableFrameState,
  event: SubtitleRetryEvent,
  batch: FrameBatchInput,
  completed: number,
): void {
  context.active();
  state.retryEvents.push({ ...event, offset: batch.offset, at: new Date().toISOString() });
  context.runtime.jobs.checkpoint(
    context.job.id,
    'ocrRetries',
    state.retryEvents,
    context.job.runId,
  );
  const warning = `${subtitleServiceFailure(event.status) ?? event.kind}；字幕批次 ${batch.offset} 第 ${event.retry} 次重试，等待 ${event.delayMs} ms。`;
  state.recognitionWarnings.add(warning);
  context.runtime.jobs.checkpoint(
    context.job.id,
    'ocrWarnings',
    [...state.recognitionWarnings],
    context.job.runId,
  );
  if (batch.selected && state.streamKeyframes) {
    context.progress(
      'frames',
      '字幕请求重试',
      warning,
      state.completedPipelineFrames,
      context.totalFrames,
    );
  } else {
    const groupCompleted = batch.onBatchProgress?.(completed);
    context.progress(
      'frames',
      '字幕请求重试',
      warning,
      groupCompleted ?? batch.offset + completed,
      batch.progressTotal,
    );
  }
}

function reportFrameProgress(
  context: SubtitleOcrFrameContext,
  state: MutableFrameState,
  done: number,
  progressTotal = state.workTotal,
): void {
  const now = performance.now();
  if (done !== progressTotal && now - state.lastReportedAt < 250) return;
  state.lastReportedAt = now;
  context.progress(
    'frames',
    state.keyframePlan || state.streamKeyframes ? '筛选并识别字幕帧' : '取帧与识别字幕',
    `${done} / ${progressTotal} 帧 · ${context.engine.name}`,
    done,
    progressTotal,
  );
}

function reportPipelineProgress(
  context: SubtitleOcrFrameContext,
  state: MutableFrameState,
  force = false,
): void {
  const completed = Math.max(
    state.completedPipelineFrames,
    Math.min(state.scannedFrames, state.recognizedThroughIndex),
  );
  const now = performance.now();
  if (!force && completed !== context.totalFrames && now - state.lastReportedAt < 250) return;
  state.lastReportedAt = now;
  state.completedPipelineFrames = completed;
  context.progress(
    'frames',
    '筛选并识别字幕帧',
    `${completed} / ${context.totalFrames} 个采样位置已处理 · 已筛选 ${state.scannedFrames} · 已识别 ${state.recognizedThroughIndex}`,
    completed,
    context.totalFrames,
  );
}
