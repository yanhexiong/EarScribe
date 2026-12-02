import { performance } from 'node:perf_hooks';
import type {
  LocalTranscriptionOutput,
  Material,
  MaterialRevision,
  Segment,
} from '@listening/contracts';
import { processTextDocument, type AudioTextAlignmentResult } from '@listening/materials';
import { saveSpeechPerformance, type Job, type Runtime } from '@listening/runtime';
import { commitProcessedRevision } from './process-material.js';
import type {
  LocalTranscriptionProgress,
  ParsedLocalTranscriptionInput,
} from './local-transcription-recognition.js';
import type { PreparedLocalTranscript } from './local-transcription-text.js';

export interface LocalTranscriptionSource {
  material: Material;
  revision: MaterialRevision | undefined;
  originalSegments: Segment[];
}

export interface PersistLocalTranscriptInput {
  runtime: Runtime;
  job: Job;
  input: ParsedLocalTranscriptionInput;
  source: LocalTranscriptionSource;
  prepared: PreparedLocalTranscript;
  alignment: AudioTextAlignmentResult;
  elapsedStarted: number;
  active(): void;
  progress: LocalTranscriptionProgress;
}

/** Builds a review revision and checkpoints its committed identity atomically. */
export async function persistLocalTranscript(
  input: PersistLocalTranscriptInput,
): Promise<LocalTranscriptionOutput> {
  const {
    runtime,
    job,
    input: task,
    source,
    prepared,
    alignment,
    elapsedStarted,
    active,
    progress,
  } = input;
  const processed = processTextDocument(
    prepared.document,
    { ...prepared.processingConfig, ...prepared.processingOptions },
    { alignment, protectedRanges: [] },
  );
  const reviewDocument = {
    ...processed,
    segments: processed.segments.map((segment) => ({
      ...segment,
      alignmentStatus:
        segment.timeStartMs !== null && segment.timeEndMs !== null
          ? ('needs_review' as const)
          : ('unmatched' as const),
    })),
  };
  active();
  progress('save-local-transcript', '保存待校对修订', '检查原文版本并写入识别与对齐结果。');
  const elapsedMs = performance.now() - elapsedStarted;
  await saveSpeechPerformance(
    runtime.dir,
    `local:${task.modelId}`,
    elapsedMs,
    task.endMs - task.startMs,
  ).catch(() => {});
  active();
  return runtime.store.transaction(() => {
    const created = commitProcessedRevision(runtime, job, {
      sourceRevision: source.revision,
      originalSegments: source.originalSegments,
      document: reviewDocument,
      alignment,
      config: prepared.processingConfig,
      processingOptions: prepared.processingOptions,
      transcriptText: prepared.transcription.text,
      transcribe: true,
      keepTranslations: task.keepTranslations ?? true,
    });
    const output = {
      materialId: source.material.id,
      revisionId: created.id,
      segmentCount: reviewDocument.segments.length,
      model: `local:${task.modelId}`,
      needsReview: true as const,
      ...(prepared.transcription.inference ? { inference: prepared.transcription.inference } : {}),
      ...(alignment.inference ? { alignmentInference: alignment.inference } : {}),
    };
    runtime.jobs.checkpoint(job.id, 'localTranscriptionOutput', output, job.runId);
    return output;
  });
}
