import type { PreparedGeneration } from './types.js';

export interface AlignmentJobOutput {
  materialId: string;
  revisionId: string;
  exerciseVersionId: unknown;
  alignment: unknown;
  transcription: {
    wordTimestampCount: number;
    segmentTimestampCount: number;
    textCharacters: number;
    provider: string;
  } | null;
  processing: unknown;
  warnings: string[];
  needsReview: boolean;
  translationCarryover?: { carriedCount: number; droppedCount: number };
}

export function alignmentJobOutput(generation: PreparedGeneration): AlignmentJobOutput {
  const { runtime, job, materialId, revision, parsed, alignmentWarnings } = generation;
  const transcription = job.checkpoints.transcriptionInfo as
    | {
        wordTimestampCount: number;
        segmentTimestampCount: number;
        textCharacters: number;
        provider: string;
      }
    | undefined;
  const output = {
    materialId,
    revisionId: revision.id,
    exerciseVersionId: job.checkpoints.alignedExerciseVersionId ?? null,
    alignment: job.checkpoints.alignmentInfo ?? null,
    transcription: transcription ?? null,
    processing: job.checkpoints.processingReport ?? null,
    warnings: [...parsed.warnings.map((warning) => warning.message), ...alignmentWarnings],
    needsReview: revision.status === 'needs_review',
    ...(revision.translationCarryover
      ? { translationCarryover: revision.translationCarryover }
      : {}),
  };
  if (output.needsReview && job.input.translation === undefined)
    runtime.jobs.update(
      job.id,
      {
        status: 'needs_review',
        stage: '音文对齐完成，请在共享时间轴试听校对各段边界',
        output,
      },
      job.runId,
    );
  return output;
}
