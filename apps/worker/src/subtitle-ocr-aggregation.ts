import {
  cleanLocalSubtitleFrames,
  deduplicateSubtitleCues,
  mergeLocalSubtitleFrames,
  mergeSubtitleFrames,
  normalizeSubtitleObservations,
  voteSubtitleWords,
  type SubtitleCue,
} from '@listening/materials';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import type { Job, Runtime, SubtitleOcrEngine } from '@listening/runtime';
import type { AuthoringProgress } from './job-context.js';

export interface SubtitleOcrAggregationContext {
  runtime: Runtime;
  job: Job;
  engine: SubtitleOcrEngine;
  frames: SubtitleOcrPreviewFrame[];
  stepMs: number;
  endMs: number;
  progress: AuthoringProgress;
  recognitionWarnings: Set<string>;
}

export interface SubtitleOcrAggregationResult {
  originalCues: SubtitleCue[];
  cues: SubtitleCue[];
  referenceFrames: SubtitleOcrPreviewFrame[];
}

export function aggregateSubtitleFrames(
  context: SubtitleOcrAggregationContext,
): SubtitleOcrAggregationResult {
  context.progress('merge', '合并字幕条与句子');
  const originalCues = mergeSubtitleFrames(
    context.frames.filter((frame) => !frame.observationOnly),
    context.stepMs,
    context.endMs,
  );
  const cleanup = context.engine.cleanupLocalText
    ? cleanLocalSubtitleFrames(context.frames)
    : undefined;
  if (cleanup) {
    const normalized = normalizeSubtitleObservations(cleanup.frames);
    cleanup.frames = normalized.frames;
    context.runtime.jobs.checkpoint(
      context.job.id,
      'ocrNormalization',
      { version: 'dictionary-v1', changes: normalized.changes },
      context.job.runId,
    );
  }
  const localMerged = cleanup
    ? mergeLocalSubtitleFrames(cleanup.frames, context.stepMs, context.endMs)
    : undefined;
  if (cleanup && localMerged) {
    context.runtime.jobs.checkpoint(
      context.job.id,
      'ocrCleanup',
      {
        version: 'local-cleanup-v1',
        dominantHeight: cleanup.dominantHeight,
        removed: cleanup.removed,
        repairs: localMerged.repairs,
        mergedVariants: localMerged.mergedVariants,
      },
      context.job.runId,
    );
    if (cleanup.removed.length || localMerged.repairs.length || localMerged.mergedVariants)
      context.recognitionWarnings.add(
        `本地字幕清洗：过滤 ${cleanup.removed.length} 条疑似背景文字，修复 ${localMerged.repairs.length} 处短时识别变化，归并 ${localMerged.mergedVariants} 处重复识别。原始帧和变更证据已保留，请校对文字。`,
      );
  }
  const deduplication = deduplicateSubtitleCues(localMerged?.cues ?? originalCues);
  context.runtime.jobs.checkpoint(
    context.job.id,
    'subtitleDeduplication',
    { version: 'temporal-v3', changes: deduplication.changes },
    context.job.runId,
  );
  const wordVotes = voteSubtitleWords(
    deduplication.cues,
    cleanup?.frames ?? context.frames,
    context.engine.restoreSpacing !== false,
  );
  context.runtime.jobs.checkpoint(
    context.job.id,
    'subtitleWordVotes',
    { version: 'word-v1', changes: wordVotes.changes },
    context.job.runId,
  );
  return {
    originalCues,
    cues: wordVotes.cues,
    referenceFrames: cleanup?.frames ?? context.frames,
  };
}
