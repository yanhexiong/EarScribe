import type { RouteRegistrar as RegisterRoute } from './route-adapter.js';
import type { FastifyRequest } from 'fastify';
import { addAbortSignal } from 'node:stream';
import {
  type Runtime,
  type ImportAsset,
  saveImportAsset,
  removeImportAsset,
  requireMediaTools,
  resolveImportRule,
  importRuleIdSchema,
  importRuleInputSchema,
  importParsingDefaults,
} from '@listening/runtime';
import { DomainError } from '@listening/domain';
import { localFileExtension } from '@listening/contracts';
import { localImportInputSchema } from '@listening/worker/imports';
import type { ImportRuleOptions } from '@listening/contracts';
import { beginRequestProcessing, markRequestCommitted, requestSignal } from './request-scope.js';
import { parseTranslationFormField } from './acquisition-translation.js';

export function registerLocalImportRoutes(route: RegisterRoute, runtime: Runtime) {
  const handle = async (request: FastifyRequest) => {
    const taskId = (request.params as { id?: string }).id;
    const prior = taskId ? runtime.jobs.get(taskId) : undefined;
    if (taskId && (!prior || prior.type !== 'local_import'))
      throw new DomainError('not_found', '本地解析任务不存在');
    if (prior && ['running', 'queued'].includes(prior.status))
      throw new DomainError('invalid_transition', '请先停止任务，再更换文件或参数');
    const fields: Record<string, string> = {};
    const assets: ImportAsset[] = [];
    const seen = new Set<string>();
    let committed = false;
    try {
      for await (const part of request.parts({
        limits: { files: 2, fields: 18, fileSize: 256 * 1024 * 1024, fieldSize: 2 * 1024 * 1024 },
      })) {
        if (seen.has(part.fieldname)) {
          if (part.type === 'file') part.file.resume();
          throw new DomainError('validation_error', '同一字段不能重复上传');
        }
        seen.add(part.fieldname);
        if (part.type === 'file') {
          if (!['audio', 'video', 'document'].includes(part.fieldname)) {
            part.file.resume();
            throw new DomainError('validation_error', '请选择音频、视频或文字文件');
          }
          if (
            part.fieldname !== 'document' &&
            assets.some((asset) => ['audio', 'video'].includes(asset.kind))
          ) {
            part.file.resume();
            throw new DomainError('validation_error', '音频和视频请选择一个');
          }
          const kind =
            part.fieldname === 'document'
              ? ['srt', 'vtt', 'ass', 'ssa'].includes(localFileExtension(part.filename))
                ? 'subtitle'
                : 'document'
              : (part.fieldname as 'audio' | 'video');
          if ((kind === 'audio' || kind === 'video') && runtime.desktop) {
            try {
              requireMediaTools(runtime.dir);
            } catch (error) {
              part.file.resume();
              throw error;
            }
          }
          addAbortSignal(requestSignal(request), part.file);
          const asset = await saveImportAsset(runtime, part.file, part.filename, kind);
          assets.push(asset);
          if (part.file.truncated)
            throw new DomainError('validation_error', '上传文件超过大小限制');
        } else {
          if (
            ![
              'title',
              'text',
              'format',
              'language',
              'collectionId',
              'importRuleId',
              'importOverrides',
              'autoStart',
              'expectedVersion',
              'removeMedia',
              'removeDocument',
              'examPackPath',
              'translation',
            ].includes(part.fieldname)
          )
            throw new DomainError('validation_error', '不支持的导入参数：' + part.fieldname);
          if (part.valueTruncated)
            throw new DomainError('validation_error', '文字内容超过大小限制');
          fields[part.fieldname] = String(part.value);
        }
      }
      beginRequestProcessing(request);
      const media = assets.find((asset) => asset.kind === 'audio' || asset.kind === 'video');
      const document = assets.find(
        (asset) => asset.kind === 'document' || asset.kind === 'subtitle',
      );
      let overrides: ImportRuleOptions = {};
      if (fields.importOverrides) {
        let raw: unknown;
        try {
          raw = JSON.parse(fields.importOverrides);
        } catch {
          throw new DomainError('validation_error', 'Invalid import settings.');
        }
        overrides = importRuleInputSchema.shape.options.parse(raw);
      }
      const chosenRuleId =
        fields.importRuleId === undefined ? prior?.input.importRuleId : fields.importRuleId || null;
      const rule = resolveImportRule(runtime, {
        channel: 'local',
        filename:
          fields.examPackPath ||
          media?.originalName ||
          document?.originalName ||
          String(
            prior?.input.examPackPath || prior?.input.mediaName || prior?.input.documentName || '',
          ),
        importRuleId: chosenRuleId ? importRuleIdSchema.parse(chosenRuleId) : undefined,
      });
      const contentType = overrides.contentType ?? rule?.options.contentType;
      const ruleOptions =
        fields.importRuleId === undefined &&
        fields.importOverrides === undefined &&
        prior?.input.importOptions
          ? (prior.input.importOptions as ImportRuleOptions)
          : {
              contentType,
              language: { ...rule?.options.language, ...overrides.language },
              parsingOptions: {
                ...importParsingDefaults(contentType),
                ...rule?.options.parsingOptions,
                ...overrides.parsingOptions,
              },
            };
      const input = localImportInputSchema.parse({
        ...(prior?.input ?? {}),
        title:
          fields.title?.trim() ||
          prior?.input.title ||
          document?.originalName ||
          media?.originalName ||
          '未命名材料',
        language:
          fields.language ?? ruleOptions.language?.sourceLanguage ?? prior?.input.language ?? 'en',
        importRuleId: rule?.id ?? null,
        importOptions: ruleOptions,
        ...(fields.collectionId !== undefined ? { collectionId: fields.collectionId || null } : {}),
        format: fields.format ?? prior?.input.format ?? 'auto',
        ...(fields.examPackPath !== undefined || media || document
          ? { examPackPath: fields.examPackPath || undefined }
          : {}),
        ...(fields.translation !== undefined
          ? { translation: parseTranslationFormField(fields.translation) }
          : {}),
        ...(fields.text !== undefined ? { text: fields.text } : {}),
        ...(fields.removeMedia === 'true'
          ? { mediaUpload: undefined, mediaName: undefined, mediaKind: undefined }
          : {}),
        ...(fields.removeDocument === 'true'
          ? { documentUpload: undefined, documentName: undefined }
          : {}),
        ...(media
          ? { mediaUpload: media.id, mediaName: media.originalName, mediaKind: media.kind }
          : {}),
        ...(document
          ? { documentUpload: document.id, documentName: document.originalName, text: undefined }
          : {}),
      });
      if (fields.autoStart !== undefined && !['true', 'false'].includes(fields.autoStart))
        throw new DomainError('validation_error', '无效启动选项');
      const autoStart = fields.autoStart !== 'false';
      if (input.mediaUpload && runtime.desktop) requireMediaTools(runtime.dir);
      requestSignal(request).throwIfAborted();
      const job = runtime.store.transaction(() => {
        if (input.collectionId) runtime.library.getShelf(input.collectionId);
        let result;
        if (prior) {
          const version = Number(fields.expectedVersion);
          if (!Number.isInteger(version) || version < 1)
            throw new DomainError('validation_error', '请刷新任务后再保存');
          const current = runtime.jobs.get(prior.id);
          if (!current) throw new DomainError('not_found', '任务已被删除');
          if (current.inputVersion !== version)
            throw new DomainError('conflict', '任务参数已被其他操作修改，请刷新后重试');
          if (['running', 'queued'].includes(current.status))
            throw new DomainError('invalid_transition', '请先停止任务再更换文件');
          if (autoStart && current.status !== 'draft')
            result = runtime.jobs.restart(prior.id, { input, expectedVersion: version });
          else {
            result = runtime.jobs.updateInput(prior.id, input, version);
            if (autoStart) result = runtime.jobs.start(prior.id);
          }
        } else
          result = autoStart
            ? runtime.jobs.enqueue('local_import', input)
            : runtime.jobs.createDraft('local_import', input);
        for (const asset of assets)
          runtime.store.put('importAssets', asset.id, { ...asset, taskId: result.id });
        return result;
      });
      committed = true;
      markRequestCommitted(request);
      if (prior)
        for (const key of ['mediaUpload', 'documentUpload'] as const) {
          const oldId = prior.input[key];
          if (typeof oldId === 'string' && oldId !== input[key])
            await removeImportAsset(runtime, oldId).catch(() => undefined);
        }
      return { jobId: job.id };
    } finally {
      if (!committed)
        for (const asset of assets)
          await removeImportAsset(runtime, asset.id).catch(() => undefined);
    }
  };
  const policy = { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 30_000 };
  route('POST', '/imports/local', handle, policy);
  route('POST', '/imports/local/:id', handle, policy);
}
