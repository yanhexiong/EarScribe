import {
  subtitleTaskSchema,
  translationGenerateSchema,
  materialRevision,
  videoSourceView,
  getExport,
  transcriptionSettingsSchema,
  transcribeExcerptInputSchema,
  runtimeRecordDecoders,
  localTranscriptionInputSchema,
  localModelDownloadInputSchema,
  configuredSourceRegistry,
  materialProcessingOptionsSchema,
  featureModelStatus,
  translationImportOptionsSchema,
  translationImportTaskInputSchema,
  type Job,
  type Runtime,
} from '@listening/runtime';
import type { TranscribeExcerptTaskInput } from '@listening/contracts';
import { clozeStageIssues } from '@listening/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { DomainError } from '@listening/domain';

export class TaskRouteFailure extends DomainError {
  constructor(
    message: string,
    code: 'not_found' | 'conflict' | 'invalid_transition' | 'system_task' | 'validation_error',
  ) {
    super(code, message);
  }
}

export function assertUserCanStopTask(type: string | undefined): void {
  if (type === 'derived_rebuild')
    throw new TaskRouteFailure('系统维护任务不能由用户取消或删除', 'system_task');
}

export const objectBody = z.record(z.string(), z.unknown());
export const idParams = (request: FastifyRequest) => request.params as Record<string, string>;

function rejectDeletedMaterial(runtime: Runtime, materialId: string): void {
  const material = runtime.store
    ?.read?.({ aggregate: 'material', id: materialId })
    .materials.find((entry) => entry.id === materialId);
  if (material?.archivedAt)
    throw new TaskRouteFailure('材料已删除，不能再启动处理任务', 'not_found');
}

const editableKeys: Record<string, readonly string[]> = {
  subtitle_ocr: [
    'engine',
    'baseRevisionId',
    'region',
    'lineFilter',
    'sampleFps',
    'rangeStartMs',
    'rangeEndMs',
    'segmentation',
    'timing',
    'chineseAsTranslation',
    'boundaryPadding',
    'keepTranslations',
    'translation',
  ],
  translate_segments: ['scope', 'segmentIds'],
  generate: [
    'materialRevisionId',
    'mode',
    'ratio',
    'useAI',
    'selector',
    'difficulty',
    'transcribe',
    'startMs',
    'endMs',
    'processingOptions',
  ],
  process_text: [
    'materialRevisionId',
    'exerciseVersionId',
    'exerciseExpectedVersion',
    'processingOptions',
    'keepTranslations',
    'translation',
  ],
  align: [
    'materialRevisionId',
    'exerciseVersionId',
    'exerciseExpectedVersion',
    'transcribe',
    'language',
    'chunkSeconds',
    'startMs',
    'endMs',
    'processingOptions',
    'keepTranslations',
    'translation',
  ],
  analyze_audio: ['title', 'processingOptions'],
  url_import: [
    'url',
    'kind',
    'title',
    'ruleId',
    'audioUrl',
    'transcriptUrl',
    'language',
    'translation',
  ],
  ocr_import: ['url', 'title', 'language', 'parseMode', 'translation'],
  local_import: ['title', 'format', 'text', 'language', 'translation'],
  source_refresh: ['sourceId'],
  source_import: ['sourceItemId', 'translation'],
  translation_import: ['source', 'overwrite'],
  transcribe_excerpt: ['startMs', 'endMs'],
  local_transcribe: [
    'modelId',
    'baseRevisionId',
    'startMs',
    'endMs',
    'language',
    'processingOptions',
    'keepTranslations',
    'translation',
  ],
};

const language = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/u);
const mode = z.enum(['comprehensive', 'vocabulary', 'listening_discrimination']);
const urlImportInput = z
  .object({
    url: z.string().url().max(8000),
    kind: z.enum(['auto', 'web', 'audio', 'video']).default('auto'),
    title: z.string().trim().min(1).max(300).optional(),
    ruleId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,79}$/u)
      .optional(),
    audioUrl: z.string().url().max(8000).optional(),
    transcriptUrl: z.string().url().max(8000).optional(),
    language: language.default('en'),
    translation: translationImportOptionsSchema.optional(),
  })
  .strict();

const localImportInput = z
  .object({
    title: z.string().trim().min(1).max(300),
    language: language.default('en'),
    format: z.enum(['auto', 'text', 'srt', 'vtt', 'ass', 'html', 'pdf', 'epub']).default('auto'),
    text: z
      .string()
      .max(2 * 1024 * 1024)
      .optional(),
    mediaKind: z.enum(['audio', 'video']).optional(),
    mediaUpload: z.string().uuid().optional(),
    documentUpload: z.string().uuid().optional(),
    mediaName: z.string().max(255).optional(),
    documentName: z.string().max(255).optional(),
    translation: translationImportOptionsSchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (!input.mediaUpload && !input.documentUpload && !input.text?.trim())
      context.addIssue({ code: 'custom', message: '请添加媒体、文字文件或粘贴原文' });
    if (input.documentUpload && input.text?.trim())
      context.addIssue({ code: 'custom', message: '文字文件与粘贴正文请选择一种' });
    if (input.mediaUpload && !input.mediaKind)
      context.addIssue({ code: 'custom', message: '媒体文件引用缺少媒体类型' });
  });

function requireHttpsDefaultPort(value: string, name: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TaskRouteFailure(`${name} 必须是有效的 HTTPS 地址`, 'validation_error');
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password)
    throw new TaskRouteFailure(`${name} 必须使用无凭据的 HTTPS 默认端口地址`, 'validation_error');
}

function omitBlank(input: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const result = { ...input };
  for (const key of keys)
    if (typeof result[key] === 'string' && !(result[key] as string).trim()) delete result[key];
  return result;
}

export function validateTranscribeExcerptInput(
  runtime: Runtime,
  raw: unknown,
): Record<string, unknown> {
  const parsed = transcribeExcerptInputSchema.parse(raw);

  const state = runtime.store.read({ aggregate: 'revision', id: parsed.materialRevisionId });
  const material = state.materials.find((item) => item.id === parsed.materialId);
  if (!material || material.archivedAt)
    throw new TaskRouteFailure('材料不存在或已删除', 'not_found');
  if (!material.mediaId) throw new TaskRouteFailure('材料没有可用于识别的音频', 'validation_error');
  const revision = state.materialRevisions.find((item) => item.id === parsed.materialRevisionId);
  if (!revision || revision.materialId !== material.id)
    throw new TaskRouteFailure('文本版本不存在或不属于此材料', 'validation_error');
  const media = runtime.store.get('media', material.mediaId, runtimeRecordDecoders.media);
  const durationMs = media?.durationMs ?? material.durationMs;
  if (!durationMs || parsed.endMs > durationMs)
    throw new TaskRouteFailure('音频范围超出材料时长', 'validation_error');

  const revisionSegments = state.segments
    .filter((segment) => segment.revisionId === revision.id)
    .sort((a, b) => a.ordinal - b.ordinal);
  const byId = new Map(revisionSegments.map((segment) => [segment.id, segment]));
  const selectedSegments = parsed.segmentIds.map((id) => {
    const segment = byId.get(id);
    if (!segment) throw new TaskRouteFailure('所选句子不属于当前文本版本', 'validation_error');
    return segment;
  });
  if (selectedSegments.some((segment) => segment.excludedFromExercises))
    throw new TaskRouteFailure('所选范围包含不可练习的句子', 'validation_error');
  const ordered = [...selectedSegments].sort((a, b) => a.ordinal - b.ordinal);
  if (new Set(parsed.segmentIds).size !== parsed.segmentIds.length)
    throw new TaskRouteFailure('所选句子不能重复', 'validation_error');
  if (
    ordered.some(
      (segment, index) => index > 0 && segment.ordinal !== ordered[index - 1]!.ordinal + 1,
    )
  )
    throw new TaskRouteFailure('请选择同一文本版本中连续的可练习句子', 'validation_error');

  const speech = featureModelStatus(runtime.dir, 'speech');
  if (!speech.configured) throw new TaskRouteFailure('请先配置语音转写服务', 'validation_error');

  return { ...parsed, segmentIds: ordered.map((segment) => segment.id) };
}

export function validateCompleteInput(
  runtime: Runtime,
  jobType: string,
  raw: unknown,
): Record<string, unknown> {
  const input = objectBody.parse(raw);
  switch (jobType) {
    case 'local_model_download':
      return localModelDownloadInputSchema.parse(input);
    case 'local_transcribe': {
      const parsed = localTranscriptionInputSchema.parse(input);
      rejectDeletedMaterial(runtime, parsed.materialId);
      if (parsed.baseRevisionId)
        materialRevision(runtime, parsed.materialId, parsed.baseRevisionId);
      return parsed;
    }
    case 'subtitle_ocr': {
      const parsed = subtitleTaskSchema.parse(input);
      const video = videoSourceView(runtime, parsed.materialId);
      if (video.status !== 'ready')
        throw new TaskRouteFailure('视频画面尚未准备好', 'validation_error');
      if (parsed.baseRevisionId)
        materialRevision(runtime, parsed.materialId, parsed.baseRevisionId);
      return { ...parsed };
    }
    case 'video_fetch': {
      const videoFetch = z
        .object({ materialId: z.string().min(1).max(300) })
        .strict()
        .parse(input);
      videoSourceView(runtime, videoFetch.materialId);
      return videoFetch;
    }
    case 'library_export':
      getExport(runtime, String(input.exportId));
      return input;
    case 'translation_import': {
      const parsed = translationImportTaskInputSchema.parse(input);
      const state = runtime.store.read({ aggregate: 'revision', id: parsed.revisionId });
      if (!state.materialRevisions.some((revision) => revision.id === parsed.revisionId))
        throw new TaskRouteFailure('文本版本不存在', 'not_found');
      return parsed;
    }
    case 'translate_segments': {
      materialRevision(runtime, String(input.materialId), String(input.revisionId));
      const parsed = translationGenerateSchema.parse({
        scope: input.scope,
        ...(input.segmentIds ? { segmentIds: input.segmentIds } : {}),
      });
      return { ...input, ...parsed };
    }
    case 'transcribe_excerpt':
      return validateTranscribeExcerptInput(runtime, raw);
    case 'url_import':
    case 'source_refresh':
    case 'source_import':
    case 'local_import':
    case 'ocr_import':
      return validateImportInput(runtime, jobType, input);
    case 'generate':
    case 'align':
    case 'process_text':
      return validateMaterialTaskInput(runtime, jobType, input);
    case 'analyze_audio':
      return validateAnalyzeAudioInput(runtime, input);
    default:
      return input;
  }
}

function validateImportInput(
  runtime: Runtime,
  jobType: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  switch (jobType) {
    case 'url_import': {
      const parsed = urlImportInput.parse(
        omitBlank(input, ['title', 'ruleId', 'audioUrl', 'transcriptUrl']),
      );
      requireHttpsDefaultPort(parsed.url, 'url');
      if (parsed.audioUrl) requireHttpsDefaultPort(parsed.audioUrl, 'audioUrl');
      if (parsed.transcriptUrl) requireHttpsDefaultPort(parsed.transcriptUrl, 'transcriptUrl');
      return parsed;
    }
    case 'source_refresh': {
      const parsed = z
        .object({ sourceId: z.string().min(1).max(300) })
        .strict()
        .parse(input);
      if (!configuredSourceRegistry(runtime.dir).has(parsed.sourceId))
        throw new TaskRouteFailure('没有配置该来源的解析规则', 'validation_error');
      return parsed;
    }
    case 'source_import': {
      const parsed = z
        .object({
          sourceId: z.string().min(1).max(300),
          sourceItemId: z.string().min(1).max(300),
          translation: translationImportOptionsSchema.optional(),
        })
        .strict()
        .parse(input);
      if (!configuredSourceRegistry(runtime.dir).has(parsed.sourceId))
        throw new TaskRouteFailure('没有配置该来源的解析规则', 'validation_error');
      return parsed;
    }
    case 'local_import':
      return localImportInput.parse(input);
    case 'ocr_import': {
      const parsed = z
        .object({
          url: z.string().url().optional(),
          uploadFile: z.string().min(1).max(120).optional(),
          originalName: z.string().max(255).optional(),
          title: z.string().trim().min(1).max(300).optional(),
          language: language.default('en'),
          parseMode: z.enum(['auto', 'ocr', 'vlm']).optional(),
          translation: translationImportOptionsSchema.optional(),
        })
        .passthrough()
        .parse(omitBlank(input, ['url', 'title']));
      if (!parsed.url && !parsed.uploadFile)
        throw new TaskRouteFailure('OCR 任务缺少文档 URL 或文件', 'validation_error');
      if (parsed.url) requireHttpsDefaultPort(parsed.url, 'url');
      if (parsed.url && parsed.uploadFile)
        throw new TaskRouteFailure('OCR 文档 URL 与已上传文件不能同时使用', 'validation_error');
      return parsed;
    }
    default:
      return input;
  }
}

function validateMaterialTaskInput(
  runtime: Runtime,
  jobType: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const commonInputSchema = z.object({
    materialId: z.string().min(1).max(300),
    materialRevisionId: z.string().min(1).max(300).optional(),
    mode: mode.default('comprehensive'),
    ratio: z.number().finite().min(0.05).max(0.6).default(0.2),
    startMs: z.number().finite().nonnegative().optional(),
    endMs: z.number().finite().positive().optional(),
    useAI: z.boolean().default(false),
    transcribe: z.boolean().default(false),
    ...transcriptionSettingsSchema.shape,
    exerciseVersionId: z.string().min(1).max(300).optional(),
    exerciseExpectedVersion: z.number().int().positive().optional(),
    processingOptions: materialProcessingOptionsSchema.optional(),
  });
  const parsed =
    jobType === 'generate'
      ? commonInputSchema
          .extend({
            selector: z.enum(['rules', 'evidence']).default('rules'),
            difficulty: z.enum(['auto', 'easy', 'medium', 'hard']).default('auto'),
          })
          .strict()
          .parse(input)
      : commonInputSchema
          .extend({
            keepTranslations: z.boolean().optional(),
            translation: translationImportOptionsSchema.optional(),
          })
          .strict()
          .parse(input);
  if (
    jobType === 'generate' &&
    parsed.useAI &&
    'selector' in parsed &&
    parsed.selector === 'evidence'
  )
    throw new TaskRouteFailure(
      'AI 挖空暂不支持按音频证据选择，请关闭 AI 或选择规则挖空。',
      'validation_error',
    );
  if (parsed.startMs !== undefined && parsed.endMs !== undefined && parsed.endMs <= parsed.startMs)
    throw new TaskRouteFailure('结束位置必须晚于开始位置', 'validation_error');
  if (
    ['align', 'process_text'].includes(jobType) &&
    parsed.exerciseVersionId &&
    parsed.exerciseExpectedVersion === undefined
  )
    throw new TaskRouteFailure('对齐练习草稿需要版本号', 'validation_error');
  if (jobType === 'generate' && (parsed.processingOptions || parsed.transcribe))
    throw new TaskRouteFailure(
      '请在第一阶段转写和处理文稿，完成校对后再生成挖空。',
      'validation_error',
    );
  rejectDeletedMaterial(runtime, parsed.materialId);
  if (jobType === 'generate') validateClozeGenerationReady(runtime, parsed.materialId, parsed);
  return parsed;
}

function validateClozeGenerationReady(
  runtime: Runtime,
  materialId: string,
  input: { materialRevisionId?: string },
): void {
  const detail = runtime.app.getMaterialDetail(materialId);
  const state = runtime.store.read({ aggregate: 'material', id: materialId });
  const revision = input.materialRevisionId
    ? state.materialRevisions.find(
        (entry) => entry.id === input.materialRevisionId && entry.materialId === materialId,
      )
    : detail.revision;
  const issues = clozeStageIssues(
    detail.material,
    revision ?? null,
    state.segments
      .filter((entry) => entry.revisionId === revision?.id)
      .sort((a, b) => a.ordinal - b.ordinal),
  );
  if (issues.length) throw new TaskRouteFailure(issues[0]!.message, 'validation_error');
}

function validateAnalyzeAudioInput(
  runtime: Runtime,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const parsed = z
    .object({
      materialId: z.string().min(1).max(300),
      title: z.string().trim().min(1).max(300).optional(),
      processingOptions: materialProcessingOptionsSchema.optional(),
    })
    .strict()
    .parse(input);
  rejectDeletedMaterial(runtime, parsed.materialId);
  return parsed;
}

export function validateInputPatch(
  runtime: Runtime,
  job: Job,
  raw: unknown,
): Record<string, unknown> {
  const input = objectBody.parse(raw);
  const allowed = editableKeys[job.type] ?? [];
  const unexpected = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unexpected.length)
    throw new TaskRouteFailure(
      `这些任务参数不可修改：${unexpected.join(', ')}`,
      'validation_error',
    );

  const next = { ...input };
  for (const key of ['title', 'ruleId', 'audioUrl', 'transcriptUrl'])
    if (
      key in next &&
      (next[key] === '' || (typeof next[key] === 'string' && !(next[key] as string).trim()))
    )
      next[key] = undefined;
  const complete = validateCompleteInput(runtime, job.type, { ...job.input, ...next });
  const normalizedPatch: Record<string, unknown> = {};
  for (const key of Object.keys(next)) normalizedPatch[key] = complete[key];
  return normalizedPatch;
}
