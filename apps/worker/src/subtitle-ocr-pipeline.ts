import {
  runtimeRecordDecoders,
  type Job,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import type { SubtitleOcrTaskOutput } from '@listening/contracts';
import type { AcousticAlignerPort, TextParserPort } from '@listening/materials';
import { prepareSubtitleAcoustics } from './subtitle-acoustic-preparation.js';
import { alignSubtitleOcr } from './subtitle-ocr-alignment.js';
import { recognizeSubtitleFrames } from './subtitle-ocr-frame-stage.js';
import { saveSubtitleOcrRevision } from './subtitle-ocr-save.js';
import { aggregateSubtitleFrames } from './subtitle-ocr-aggregation.js';
import { profileSubtitleOcr } from './subtitle-ocr-profile.js';
import { prepareSubtitleOcrText } from './subtitle-ocr-text-stage.js';
import {
  collectCaptionObservations,
  collectCropWordObservations,
  type SubtitleOcrObservationContext,
} from './subtitle-ocr-observations.js';
import type { AuthoringProgress } from './job-context.js';
import type { PreparedSubtitleOcrSource } from './subtitle-ocr-source.js';

type PreparedAcoustics = Awaited<ReturnType<typeof prepareSubtitleAcoustics>>;

export interface SubtitleOcrPipelineContext {
  runtime: Runtime;
  job: Job;
  source: PreparedSubtitleOcrSource;
  engine: SubtitleOcrEngine;
  parser: TextParserPort;
  aligner: AcousticAlignerPort;
  acoustics: PreparedAcoustics | undefined;
  signal: AbortSignal;
  abort(reason: unknown): void;
  active(): void;
  progress: AuthoringProgress;
}

export async function runSubtitleOcrPipeline(
  context: SubtitleOcrPipelineContext,
): Promise<SubtitleOcrTaskOutput & { needsReview: true }> {
  const {
    runtime,
    job,
    source,
    engine,
    parser,
    aligner,
    acoustics,
    signal,
    abort,
    active,
    progress,
  } = context;
  const { input, material, base, initialVersion, initialCurrent, start, end } = source;
  const videoKey = runtime.store.get(
    'videoSources',
    material.id,
    runtimeRecordDecoders.videoSources,
  )!.filename;
  const step = 1000 / input.sampleFps,
    total = Math.ceil((end - start) / step);
  const frameStage = await recognizeSubtitleFrames({
    runtime,
    job,
    engine,
    taskInput: input,
    materialId: material.id,
    videoKey,
    startMs: start,
    endMs: end,
    stepMs: step,
    totalFrames: total,
    signal,
    abort,
    active,
    progress,
  });
  const observationContext: SubtitleOcrObservationContext = {
    runtime,
    job,
    engine,
    taskInput: input,
    materialId: material.id,
    startMs: start,
    endMs: end,
    stepMs: step,
    signal,
    active,
    progress,
    frameStage,
  };
  const captionObservations = await collectCaptionObservations(observationContext);
  frameStage.frames.splice(0, frameStage.frames.length, ...captionObservations.frames);
  const aggregation = aggregateSubtitleFrames({
    runtime,
    job,
    engine,
    frames: frameStage.frames,
    stepMs: step,
    endMs: end,
    progress,
    recognitionWarnings: frameStage.recognitionWarnings,
  });
  const cropObservations = await collectCropWordObservations({
    ...observationContext,
    cues: aggregation.cues,
    referenceFrames: aggregation.referenceFrames,
  });
  cropObservations.warnings.forEach((warning) => frameStage.recognitionWarnings.add(warning));
  const { selectedFrameCount } = await profileSubtitleOcr({
    runtime,
    job,
    engine,
    frameStage,
    supplementalCount: captionObservations.supplementalCount,
    sampledFrames: total,
  });
  engine.close?.();
  const textStage = prepareSubtitleOcrText({
    runtime,
    engine,
    taskInput: input,
    baseSegments: base?.segments,
    originalCues: aggregation.originalCues,
    cues: cropObservations.cues,
    recognitionWarnings: frameStage.recognitionWarnings,
    progress,
  });
  const alignmentResult = await alignSubtitleOcr({
    runtime,
    taskInput: input,
    mediaId: material.mediaId!,
    durationMs: material.durationMs!,
    startMs: start,
    endMs: end,
    text: textStage.text,
    segments: textStage.segments,
    parser,
    aligner,
    acoustics,
    signal,
    active,
    progress,
  });
  textStage.warnings.push(...alignmentResult.warnings);
  progress('save', '保存新的待校对修订');
  active();
  return saveSubtitleOcrRevision({
    runtime,
    job,
    taskInput: input,
    engine,
    materialId: material.id,
    baseRevision: base,
    initialCurrentRevisionId: initialCurrent,
    initialBaseRevisionVersion: initialVersion,
    transcriptOptions: textStage.options,
    active,
    transcript: {
      text: textStage.text,
      rawText: textStage.rawText,
      cues: textStage.cues,
      sentences: textStage.sentences,
      segments: textStage.segments,
      keyframePlan: frameStage.keyframePlan,
      sampledFrameCount: total,
      selectedFrameCount,
      alignment: alignmentResult.alignment,
      alignmentSourceSegments: alignmentResult.alignmentSourceSegments,
      spellingCheck: textStage.spellingCheck,
      spacingRepairCount: textStage.spacingRepairCount,
      warnings: textStage.warnings,
    },
  });
}
