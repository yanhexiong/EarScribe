import {
  saveSubtitleOcrPerformance,
  type Job,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import type { SubtitleOcrFrameStageResult } from './subtitle-ocr-frame-stage.js';

export interface ProfileSubtitleOcrInput {
  runtime: Runtime;
  job: Job;
  engine: SubtitleOcrEngine;
  frameStage: SubtitleOcrFrameStageResult;
  supplementalCount: number;
  sampledFrames: number;
}

export async function profileSubtitleOcr(
  input: ProfileSubtitleOcrInput,
): Promise<{ selectedFrameCount: number }> {
  const { runtime, job, engine, frameStage, supplementalCount, sampledFrames } = input;
  const selectedFrameCount = frameStage.workTotal + supplementalCount;
  const frameWorkElapsedMs = performance.now() - frameStage.frameWorkStartedAt;
  const ocrProfile = engine.getProfile?.() ?? {};
  const workerModelInitMs = Math.max(0, ocrProfile.workerModelInitSeconds ?? 0) * 1000;
  const calibrationFrameWorkMs = Math.max(0, frameWorkElapsedMs - workerModelInitMs);
  const keyframeExtractionMs = frameStage.keyframePlan?.extractionMs ?? 0;
  const keyframeSelectionMs = frameStage.keyframePlan?.selectionMs ?? 0;
  const ocrRequestWallMs = Math.max(0, ocrProfile.wallSeconds ?? 0) * 1000;
  const serialFrameStagesMs = keyframeExtractionMs + keyframeSelectionMs + ocrRequestWallMs;
  const frameProfile = {
    ...ocrProfile,
    sampledFrames,
    selectedFrames: selectedFrameCount,
    skipRatio: Math.max(0, 1 - selectedFrameCount / sampledFrames),
    frameWorkElapsedMs,
    workerModelInitMs,
    calibrationFrameWorkMs,
    secondsPerFrame: calibrationFrameWorkMs / 1000 / Math.max(1, selectedFrameCount),
    framePipeline: {
      enabled: frameStage.streamKeyframes,
      decodeThreads: engine.framePipelineCpu?.decodeThreads ?? 0,
      queueCapacity: frameStage.streamKeyframes ? frameStage.frameBatchSize * 2 : 0,
      maxQueued: frameStage.framePipelineMaxQueueDepth,
      totalCpuBudget: engine.framePipelineCpu?.totalBudget ?? 0,
      ocrCpuBudget: engine.framePipelineCpu?.ocrBudget ?? 0,
      keyframeExtractionMs,
      keyframeSelectionMs,
      keyframeBackpressureMs: frameStage.keyframeBackpressureMs,
      ocrRequestWallMs,
      recognitionBatchWallMs: frameStage.recognitionBatchWallMs,
      pipelineObservedWallMs: frameStage.pipelineObservedWallMs,
      observedWallMs: frameWorkElapsedMs,
      overlapSavingsEstimateMs: frameStage.streamKeyframes
        ? Math.max(0, serialFrameStagesMs - frameWorkElapsedMs)
        : 0,
    },
  };
  runtime.jobs.checkpoint(job.id, 'ocrPerformance', frameProfile, job.runId);
  if (
    engine.calibrationKind &&
    selectedFrameCount <= sampledFrames &&
    !frameStage.reusedOcrFrameCheckpoint &&
    !frameStage.reusedKeyframePlan
  ) {
    try {
      await saveSubtitleOcrPerformance(runtime.dir, {
        engine: engine.calibrationKind,
        secondsPerFrame: frameProfile.secondsPerFrame,
        skipRatio: frameProfile.skipRatio,
        sampledFrames,
        observedAt: new Date().toISOString(),
      });
    } catch {
      frameStage.recognitionWarnings.add('本次识别已完成，但未能保存本地 OCR 耗时校准。');
    }
  }
  return { selectedFrameCount };
}
