import type { MaterialDetail, MaterialRevision, Segment } from '@listening/contracts';
import {
  resolveFeatureModel,
  revisionMetadata,
  runtimeRecordDecoders,
  transcriptionSettingsSchema,
} from '@listening/runtime';
import type { ParsedDocument } from '@listening/materials';
import type { GenerationInput, ValidatedGeneration } from './types.js';
import { combineProcessingConfig } from './types.js';

export async function validateGeneration(input: GenerationInput): Promise<ValidatedGeneration> {
  const { runtime, adapters, job, operations } = input;
  const { app, store, dir } = runtime;
  const tracksAlignment = job.type === 'align' || job.input.transcribe === true;
  if (tracksAlignment) operations.progress('validate-material', '校验材料、原文和处理参数');
  const materialId = String(job.input.materialId);
  const detail = app.getMaterialDetail(materialId);
  const revision = selectRevision(runtime, job, detail.revision);
  if (revision && revision.materialId !== materialId) throw new Error('文本版本不属于此材料');
  const parsed = await loadRevisionDocument(runtime, adapters, revision);
  const originalSegments = readRevisionSegments(runtime, revision);
  const groupedDocument = preserveEditorGrouping(parsed, revision, originalSegments);
  const processingConfig = combineProcessingConfig(
    input.baseProcessingConfig,
    input.savedProcessingOptions,
  );
  const media = detail.material.mediaId
    ? store.get('media', detail.material.mediaId, runtimeRecordDecoders.media)
    : undefined;
  const shouldAlign = tracksAlignment;
  const shouldTranscribe = job.input.transcribe === true || (shouldAlign && !revision);
  const transcriptionSettings = transcriptionSettingsSchema.parse({
    language: job.input.language,
    chunkSeconds: job.input.chunkSeconds,
  });
  if (!revision && !shouldAlign) throw new Error('请先添加原文，或先转写音频获得文字');
  if (shouldTranscribe && !media) throw new Error('缺少对应音频');
  const configs: ValidatedGeneration['configs'] = {};
  if (job.input.useAI === true && job.input.selector !== 'evidence')
    configs.text = resolveFeatureModel(dir, 'cloze').legacyConfig;
  if (shouldTranscribe) configs.speech = resolveFeatureModel(dir, 'speech').legacyConfig;
  if (tracksAlignment) operations.finishStep('validate-material', '材料、文字版本和处理参数有效');

  return {
    runtime,
    adapters,
    job,
    operations,
    materialId,
    detail,
    revision,
    parsed: groupedDocument,
    originalSegments,
    configs,
    processingConfig,
    savedProcessingOptions: input.savedProcessingOptions,
    media,
    shouldAlign,
    shouldTranscribe,
    transcriptionSettings,
    alignmentWarnings: [],
  };
}

function selectRevision(
  runtime: GenerationInput['runtime'],
  job: GenerationInput['job'],
  currentRevision: MaterialRevision | null,
): MaterialRevision | null {
  let revision = job.input.materialRevisionId
    ? (revisionMetadata(runtime, String(job.input.materialRevisionId)) ?? null)
    : currentRevision;
  if (job.checkpoints.alignedRevisionId)
    revision = revisionMetadata(runtime, String(job.checkpoints.alignedRevisionId)) ?? revision;
  return revision;
}

async function loadRevisionDocument(
  runtime: GenerationInput['runtime'],
  adapters: GenerationInput['adapters'],
  revision: MaterialRevision | null,
): Promise<ParsedDocument | null> {
  if (!revision) return null;
  return (
    runtime.store.get('documents', revision.id, runtimeRecordDecoders.documents) ??
    (await adapters.parser.parse({ format: 'text', content: revision.correctedText }))
  );
}

function readRevisionSegments(
  runtime: GenerationInput['runtime'],
  revision: MaterialRevision | null,
): Segment[] {
  return revision
    ? runtime.store
        .read({ aggregate: 'revision', id: revision.id })
        .segments.filter((segment) => segment.revisionId === revision.id)
        .sort((left, right) => left.ordinal - right.ordinal)
    : [];
}

function preserveEditorGrouping(
  parsed: ParsedDocument | null,
  revision: MaterialRevision | null,
  originalSegments: Segment[],
): ParsedDocument | null {
  if (!parsed || !revision || !originalSegments.length) return parsed;
  return {
    ...parsed,
    text: revision.correctedText,
    segments: originalSegments.map((segment, ordinal) => {
      const prior = parsed.segments.find(
        (item) => item.text === segment.text && item.startOffset === segment.textStartOffset,
      );
      return {
        id: segment.id,
        ordinal,
        text: segment.text,
        chapterId: prior?.chapterId ?? parsed.chapters[0]?.id ?? parsed.id + ':chapter:0',
        paragraphId: prior?.paragraphId ?? parsed.id + ':paragraph:' + ordinal,
        startOffset: segment.textStartOffset,
        endOffset: segment.textEndOffset,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        alignmentStatus: segment.alignmentStatus,
        excludedFromExercises: segment.excludedFromExercises,
        metadata: segment.metadata,
        confidence: prior?.confidence ?? null,
        evidence: prior?.evidence ?? [],
        sourceAnchor: prior?.sourceAnchor ?? {
          kind: 'paragraph' as const,
          ordinal,
          sourceId: segment.id,
          pageNumber: null,
          href: null,
          startOffset: segment.textStartOffset,
          endOffset: segment.textEndOffset,
        },
      };
    }),
  };
}
