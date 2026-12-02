import { carryTimedTranslations, saveTranslation } from '@listening/domain';
import {
  rebindAlignmentToRevision,
  materialRevision,
  type Job,
  type Runtime,
} from '@listening/runtime';
import type {
  NewSegmentInput,
  SubtitleOcrTaskInput,
  SubtitleOcrTaskOutput,
  MaterialProcessingOptions,
  TranscriptSpellingCheck,
} from '@listening/contracts';
import type { AudioTextAlignmentResult, ParsedDocument, SubtitleCue } from '@listening/materials';
import type { SubtitleOcrEngine } from '@listening/runtime';
import type { KeyframePlan } from './subtitle-keyframe-plan.js';

type MaterialRevisionSnapshot = ReturnType<typeof materialRevision>;

export interface SaveSubtitleOcrRevisionInput {
  runtime: Runtime;
  job: Job;
  taskInput: SubtitleOcrTaskInput;
  engine: SubtitleOcrEngine;
  materialId: string;
  baseRevision: MaterialRevisionSnapshot | null;
  initialCurrentRevisionId: string | null;
  initialBaseRevisionVersion: number | undefined;
  transcriptOptions: MaterialProcessingOptions;
  active(): void;
  transcript: {
    text: string;
    rawText: string;
    cues: SubtitleCue[];
    sentences: SubtitleCue[];
    segments: NewSegmentInput[];
    keyframePlan?: KeyframePlan;
    sampledFrameCount: number;
    selectedFrameCount: number;
    alignment?: AudioTextAlignmentResult;
    alignmentSourceSegments?: ParsedDocument['segments'];
    spellingCheck: TranscriptSpellingCheck;
    spacingRepairCount: number;
    warnings: string[];
  };
}

export function saveSubtitleOcrRevision(
  input: SaveSubtitleOcrRevisionInput,
): SubtitleOcrTaskOutput & { needsReview: true } {
  const { runtime, job, taskInput, engine, materialId, baseRevision, transcript } = input;
  const { active } = input;
  return runtime.store.transaction(() => {
    active();
    const current = runtime.app.getMaterialDetail(materialId);
    if (
      current.material.currentRevisionId !== input.initialCurrentRevisionId ||
      (baseRevision &&
        materialRevision(runtime, materialId, baseRevision.revision.id).revision?.version !==
          input.initialBaseRevisionVersion)
    )
      throw new Error('识别期间文稿已修改，请重启任务后再生成新修订');

    const revision = runtime.app.createRevision(materialId, {
      correctedText: transcript.text,
      rawText: transcript.rawText,
      transcriptKind: 'provided',
      keepTranslations: taskInput.keepTranslations ?? true,
      status: 'needs_review',
      segments: transcript.segments,
    });
    const saved = materialRevision(runtime, materialId, revision.id).segments;
    if (transcript.alignment) {
      if (!transcript.alignmentSourceSegments)
        throw new Error('声学对齐缺少对应的来源句子，无法安全保存');
      runtime.store.put(
        'alignments',
        revision.id,
        rebindAlignmentToRevision(transcript.alignment, transcript.alignmentSourceSegments, saved),
      );
    }
    // An explicitly selected older OCR base keeps its own translation layer.
    if (
      baseRevision &&
      revision.parentRevisionId !== baseRevision.revision.id &&
      taskInput.keepTranslations !== false
    )
      runtime.store.run(
        (state) => {
          state.translations = (state.translations ?? []).filter(
            (row) => row.revisionId !== revision.id,
          );
          const targets = state.segments.filter((segment) => segment.revisionId === revision.id);
          const summary = carryTimedTranslations(
            state,
            baseRevision.segments,
            targets,
            transcript.segments,
            new Date().toISOString(),
          );
          const stored = state.materialRevisions.find((item) => item.id === revision.id);
          if (stored) stored.translationCarryover = summary;
        },
        { aggregate: 'revisions', ids: [baseRevision.revision.id, revision.id] },
      );
    if (taskInput.chineseAsTranslation && taskInput.lineFilter === 'english')
      runtime.store.run(
        (state) => {
          for (const [index, segment] of saved.entries()) {
            const translation = transcript.sentences[index]?.translation;
            if (!translation) continue;
            const existing = state.translations?.find(
              (item) => item.segmentId === segment.id && item.revisionId === revision.id,
            );
            if (existing?.source === 'user') continue;
            saveTranslation(
              state,
              revision.id,
              segment.id,
              translation,
              'subtitle',
              existing?.version ?? null,
              new Date().toISOString(),
              { kind: 'ocr' },
            );
          }
        },
        { aggregate: 'revision', id: revision.id },
      );
    const translationCount = (
      runtime.store.read({ aggregate: 'revision', id: revision.id }).translations ?? []
    ).filter((translation) => translation.revisionId === revision.id).length;
    runtime.store.put('materialProcessingOptions', revision.id, input.transcriptOptions);
    const output: SubtitleOcrTaskOutput & { needsReview: true } = {
      keyframes: transcript.keyframePlan
        ? {
            sampledFrames: transcript.sampledFrameCount,
            selectedFrames: transcript.selectedFrameCount,
            extractionMs: transcript.keyframePlan.extractionMs,
            selectionMs: transcript.keyframePlan.selectionMs,
            threshold: engine.keyframeThreshold!,
          }
        : undefined,
      revisionId: revision.id,
      cueCount: transcript.cues.length,
      segmentCount: saved.length,
      lowConfidenceCount: transcript.sentences.filter(
        (sentence) => sentence.confidence === null || sentence.confidence < 0.85,
      ).length,
      alignmentEngine: transcript.alignment?.provider ?? undefined,
      alignmentModelSha256: transcript.alignment?.modelSha256,
      inference: engine.getInferenceDiagnostics?.(),
      alignmentInference: transcript.alignment?.inference,
      listeningReviewCount: transcript.segments.filter(
        (segment) => segment.alignmentReview?.needsListeningReview,
      ).length,
      timingReviewCount: transcript.segments.filter(
        (segment) => segment.alignmentStatus === 'needs_review',
      ).length,
      translationCount,
      spellingCheck: transcript.spellingCheck,
      spacingRepairCount: transcript.spacingRepairCount,
      warnings: [...new Set(transcript.warnings)],
      needsReview: true,
    };
    runtime.jobs.checkpoint(job.id, 'subtitleOutput', output, job.runId);
    return output;
  });
}
