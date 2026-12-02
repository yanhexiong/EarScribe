import { runtimeRecordDecoders } from '@listening/runtime';
import type {
  Blank,
  ExerciseVersion,
  MaterialProcessingOptions,
  MaterialRevision,
  Segment,
  TextProcessingConfig,
} from '@listening/contracts';
import {
  processTextDocument,
  resolveReviewWords,
  type ParsedDocument,
  type TextParserPort,
  type AudioTextAlignmentResult,
} from '@listening/materials';
import {
  materialProcessingOptionsFromConfig,
  saveMaterialProcessingOptions,
  toSegments,
  rebindAlignmentToRevision,
  type Runtime,
  type Job,
} from '@listening/runtime';

export function protectedBlankRanges(runtime: Runtime, job: Job, originalSegments: Segment[]) {
  return runtime.store
    .read({ aggregate: 'exercise', id: String(job.input.exerciseVersionId) })
    .blanks.filter((blank) => blank.exerciseVersionId === job.input.exerciseVersionId)
    .flatMap((blank) => {
      const segment = originalSegments.find((s) => s.id === blank.segmentId);
      return segment
        ? [
            {
              startOffset: segment.textStartOffset + blank.startOffset,
              endOffset: segment.textStartOffset + blank.endOffset,
            },
          ]
        : [];
    });
}

export function alignmentWithProcessedSegments(
  document: ParsedDocument,
  alignment: AudioTextAlignmentResult,
  revisionSegments: readonly Segment[],
): AudioTextAlignmentResult {
  const documentAlignment = {
    ...alignment,
    segments: document.segments.map((segment) => ({
      segmentId: segment.id,
      sourceStartOffset: segment.startOffset,
      sourceEndOffset: segment.endOffset,
      timeStartMs: segment.timeStartMs,
      timeEndMs: segment.timeEndMs,
      status: segment.alignmentStatus,
      confidence: segment.confidence,
      evidence: segment.evidence,
    })),
    unmatchedText: alignment.unmatchedText.map((entry) => {
      if (entry.segmentId === null) return entry;
      // Re-segmentation can change IDs while retaining document-wide offsets.
      const matches =
        entry.startOffset < entry.endOffset &&
        document.text.slice(entry.startOffset, entry.endOffset) === entry.text
          ? document.segments.filter(
              (segment) =>
                segment.startOffset <= entry.startOffset && segment.endOffset >= entry.endOffset,
            )
          : [];
      return { ...entry, segmentId: matches.length === 1 ? matches[0]!.id : null };
    }),
  };
  return rebindAlignmentToRevision(documentAlignment, document.segments, revisionSegments);
}

interface DraftRebaseContext {
  runtime: Runtime;
  job: Job;
  target: ExerciseVersion;
  blanks: Blank[];
  originalSegments: Segment[];
  document: ParsedDocument;
  revisionId: string;
  createdSegments: Segment[];
}

function rebaseProcessedDraft(context: DraftRebaseContext): number {
  const originalBlanks = context.blanks.filter(
    (blank) => blank.exerciseVersionId === context.target.id,
  );
  let removedBlankCount = 0;
  const mappedBlanks = originalBlanks.flatMap((blank) => {
    const oldSegment = context.originalSegments.find((segment) => segment.id === blank.segmentId);
    if (!oldSegment) throw new Error('原文片段不存在，无法保留挖空');
    const start = oldSegment.textStartOffset + blank.startOffset;
    const end = oldSegment.textStartOffset + blank.endOffset;
    if (
      context.createdSegments.some(
        (segment) =>
          segment.metadata && segment.textStartOffset < end && segment.textEndOffset > start,
      )
    ) {
      removedBlankCount++;
      return [];
    }
    const segment = context.createdSegments.find(
      (candidate) =>
        !candidate.excludedFromExercises &&
        candidate.textStartOffset <= start &&
        candidate.textEndOffset >= end,
    );
    if (!segment || context.document.text.slice(start, end) !== blank.answer)
      throw new Error('原文变化导致挖空无法映射，请先校对练习草稿');
    return [
      {
        ...blank,
        segmentId: segment.id,
        startOffset: start - segment.textStartOffset,
        endOffset: end - segment.textStartOffset,
      },
    ];
  });
  if (!mappedBlanks.length)
    throw new Error('清洗会移除这份草稿的全部挖空；请从材料页重新处理原文后，再生成新练习');
  const selectedSegments = context.originalSegments.filter((segment) =>
    context.target.segmentIds.includes(segment.id),
  );
  const segmentIds = context.createdSegments
    .filter(
      (segment) =>
        !segment.excludedFromExercises &&
        selectedSegments.some(
          (original) =>
            original.textStartOffset < segment.textEndOffset &&
            original.textEndOffset > segment.textStartOffset,
        ),
    )
    .map((segment) => segment.id);
  const updated = context.runtime.app.updateExerciseDraft(
    context.target.id,
    context.target.version,
    {
      materialRevisionId: context.revisionId,
      title: context.target.title,
      mode: context.target.mode,
      segmentIds,
      blanks: mappedBlanks,
      generationSettings: context.target.generationSettings,
      status: 'needs_review',
    },
  );
  context.runtime.jobs.checkpoint(
    context.job.id,
    'alignedExerciseVersionId',
    updated.exerciseVersion.id,
    context.job.runId,
  );
  context.job.checkpoints.alignedExerciseVersionId = updated.exerciseVersion.id;
  return removedBlankCount;
}

export function commitProcessedRevision(
  runtime: Runtime,
  job: Job,
  input: {
    sourceRevision?: MaterialRevision;
    originalSegments: Segment[];
    document: ParsedDocument;
    alignment: AudioTextAlignmentResult;
    config: TextProcessingConfig;
    processingOptions?: MaterialProcessingOptions;
    transcriptText?: string | null;
    transcribe?: boolean;
    keepTranslations?: boolean;
  },
) {
  const { sourceRevision, originalSegments, document, alignment, config } = input;
  const processingOptions = input.processingOptions ?? materialProcessingOptionsFromConfig(config);
  const materialId = String(job.input.materialId);
  return runtime.store.transaction(() => {
    runtime.jobs.assertActive(job.id, job.runId);
    const state = runtime.store.read({ aggregate: 'material', id: String(job.input.materialId) });
    if (
      sourceRevision &&
      state.materialRevisions.find((r) => r.id === sourceRevision.id)?.version !==
        sourceRevision.version
    )
      throw new Error('原文已在对齐期间修改，请刷新后重新处理');
    const target = job.input.exerciseVersionId
      ? state.exerciseVersions.find((v) => v.id === job.input.exerciseVersionId)
      : undefined;
    if (
      job.input.exerciseVersionId &&
      (!target ||
        target.materialRevisionId !== sourceRevision?.id ||
        target.version !== job.input.exerciseExpectedVersion ||
        !['draft', 'needs_review'].includes(target.status))
    )
      throw new Error('练习草稿已在对齐期间修改或发布，请刷新后重新处理');
    const segments = toSegments(document).map((segment) => {
      const evidence = alignment.segments.filter(
        (s) =>
          s.sourceStartOffset < segment.textEndOffset &&
          s.sourceEndOffset > segment.textStartOffset,
      );
      return {
        ...segment,
        ...(alignment.provider?.startsWith('wav2vec2-base') && evidence.length
          ? {
              alignmentReview: {
                engine: alignment.provider,
                confidence: Math.min(...evidence.map((s) => s.confidence ?? 0)),
                needsListeningReview: evidence.some((s) =>
                  s.evidence.includes('listening_review_recommended'),
                ),
                reasons: [...new Set(evidence.flatMap((s) => s.evidence))],
              },
            }
          : {}),
      };
    });
    const created = runtime.app.createRevision(materialId, {
      rawText: sourceRevision?.rawText ?? document.originalText ?? document.text,
      transcriptText: input.transcriptText ?? sourceRevision?.transcriptText,
      correctedText: document.text,
      transcriptKind: input.transcribe ? 'transcription' : 'edited',
      keepTranslations: input.keepTranslations ?? true,
      status: segments.some(
        (s) =>
          !s.excludedFromExercises &&
          (s.timeStartMs == null ||
            s.timeEndMs == null ||
            !['aligned', 'manual'].includes(s.alignmentStatus ?? 'unmatched')),
      )
        ? 'needs_review'
        : 'draft',
      segments,
    });
    saveMaterialProcessingOptions(runtime, created.id, processingOptions);
    runtime.store.put('documents', created.id, document);
    const originalDocument =
      sourceRevision && runtime.store.get('originalDocuments', sourceRevision.id);
    if (originalDocument) runtime.store.put('originalDocuments', created.id, originalDocument);
    const createdSegments = runtime.store
      .read({ aggregate: 'revision', id: created.id })
      .segments.filter((s) => s.revisionId === created.id);
    runtime.store.put(
      'alignments',
      created.id,
      alignmentWithProcessedSegments(document, alignment, createdSegments),
    );
    const removedBlankCount = target
      ? rebaseProcessedDraft({
          runtime,
          job,
          target,
          blanks: state.blanks,
          originalSegments,
          document,
          revisionId: created.id,
          createdSegments,
        })
      : 0;
    const report = {
      config,
      sourceRevisionId: sourceRevision?.id ?? null,
      metadataCount: segments.filter((s) => s.metadata).length,
      bodySegmentCount: segments.filter((s) => !s.excludedFromExercises).length,
      removedBlankCount,
      warnings: document.warnings.map((w) => w.message),
    };
    runtime.store.put('processingReports', created.id, report);
    runtime.jobs.checkpoint(job.id, 'processingReport', report, job.runId);
    runtime.jobs.checkpoint(job.id, 'alignedRevisionId', created.id, job.runId);
    job.checkpoints.processingReport = report;
    job.checkpoints.alignedRevisionId = created.id;
    return created;
  });
}

export async function reprocessMaterial(
  runtime: Runtime,
  job: Job,
  parser: TextParserPort,
  config: TextProcessingConfig,
) {
  if (job.checkpoints.processedOutput) return job.checkpoints.processedOutput;
  if (typeof job.checkpoints.alignedRevisionId === 'string') {
    const existing = runtime.store
      .read({
        aggregate: 'revisions',
        ids: [job.checkpoints.alignedRevisionId],
        metadataOnly: true,
      })
      .materialRevisions.find(
        (r) => r.id === job.checkpoints.alignedRevisionId && r.materialId === job.input.materialId,
      );
    if (existing)
      return {
        materialId: existing.materialId,
        revisionId: existing.id,
        exerciseVersionId: job.checkpoints.alignedExerciseVersionId ?? null,
        needsReview: true,
        processing: job.checkpoints.processingReport,
        reused: true,
      };
  }
  const state = runtime.store.read({ aggregate: 'material', id: String(job.input.materialId) });
  const source = state.materialRevisions.find(
    (r) => r.id === job.input.materialRevisionId && r.materialId === job.input.materialId,
  );
  if (!source) throw new Error('待处理原文版本不存在');
  const segments = state.segments
    .filter((s) => s.revisionId === source.id)
    .sort((a, b) => a.ordinal - b.ordinal);
  const base = await parser.parse({ format: 'text', content: source.correctedText });
  const document: ParsedDocument = {
    ...base,
    text: source.correctedText,
    segments: segments.map((s, i) => ({
      id: s.id,
      ordinal: i,
      text: s.text,
      chapterId:
        base.paragraphs.find(
          (paragraph) =>
            paragraph.startOffset <= s.textStartOffset && paragraph.endOffset >= s.textEndOffset,
        )?.chapterId ??
        base.chapters[0]?.id ??
        base.id,
      paragraphId: (() => {
        const paragraph = base.paragraphs.find(
          (candidate) =>
            candidate.startOffset <= s.textStartOffset && candidate.endOffset >= s.textEndOffset,
        );
        const id = paragraph?.id ?? `${base.id}:unmapped:${i}`;
        return s.metadata || s.excludedFromExercises ? `${id}:boundary:${i}` : id;
      })(),
      startOffset: s.textStartOffset,
      endOffset: s.textEndOffset,
      timeStartMs: s.timeStartMs,
      timeEndMs: s.timeEndMs,
      alignmentStatus: s.alignmentStatus,
      confidence: null,
      evidence: [],
      excludedFromExercises: s.metadata ? false : s.excludedFromExercises,
      sourceAnchor: {
        kind: 'paragraph',
        ordinal: i,
        sourceId: s.id,
        pageNumber: null,
        href: null,
        startOffset: s.textStartOffset,
        endOffset: s.textEndOffset,
      },
    })),
  };
  const words = segments.flatMap((segment) =>
    resolveReviewWords({
      segment,
      revisions: state.materialRevisions,
      segments: state.segments,
      alignmentForRevision: (id) =>
        runtime.store.get('alignments', id, runtimeRecordDecoders.alignments),
    }),
  );
  const alignment: AudioTextAlignmentResult = {
    schemaVersion: 1,
    documentId: document.id,
    status: 'needs_review',
    segments: [],
    words,
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: words.length,
    sourceWordCount: words.length,
    timedWordCount: words.filter((w) => w.timeStartMs != null).length,
    confidence: null,
    confidenceBasis: 'none',
    method: words.length ? 'acoustic_forced_alignment' : 'provided_timestamps',
    provider: null,
    warnings: [],
  };
  const processed = processTextDocument(document, config, {
    alignment,
    protectedRanges: protectedBlankRanges(runtime, job, segments),
  });
  const created = commitProcessedRevision(runtime, job, {
    sourceRevision: source,
    originalSegments: segments,
    document: processed,
    alignment,
    config,
    processingOptions:
      (job.checkpoints.materialProcessingOptions as MaterialProcessingOptions | undefined) ??
      (job.input.processingOptions as MaterialProcessingOptions | undefined) ??
      materialProcessingOptionsFromConfig(config),
    keepTranslations: job.input.keepTranslations !== false,
  });
  const output = {
    materialId: source.materialId,
    revisionId: created.id,
    exerciseVersionId: job.checkpoints.alignedExerciseVersionId ?? null,
    needsReview: true,
    processing: job.checkpoints.processingReport,
    warnings: processed.warnings.map((w) => w.message),
  };
  runtime.jobs.checkpoint(job.id, 'processedOutput', output, job.runId);
  return output;
}
