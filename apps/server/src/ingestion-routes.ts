import type { RouteRegistrar as RegisterRoute } from './route-adapter.js';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { extname, join } from 'node:path';
import { writeFile, unlink } from 'node:fs/promises';
import {
  detectImportLink,
  importContentTypeSchema,
  importLanguageSchema,
  importLanguageTagSchema,
  importParsingOptionsSchema,
  importRuleIdSchema,
  normalizeImportLink,
  readParserRules,
  saveParserRule,
  setParserRuleEnabled,
  removeParserRule,
  importParserRules,
  exportParserRules,
  readModelSettings,
  probeVideoCaptions,
  translationImportOptionsSchema,
  type Runtime,
} from '@listening/runtime';
import { DomainError } from '@listening/domain';
import type { ParserRule, ParserRuleBundle } from '@listening/contracts';
import { previewWebImport } from '@listening/worker/imports';
import {
  beginRequestProcessing,
  markRequestCommitted,
  requestSignal,
  readUpload,
} from './request-scope.js';
import { parseTranslationFormField } from './acquisition-translation.js';
import { registerImportRuleRoutes } from './import-rule-routes.js';

const params = (r: FastifyRequest) => r.params as Record<string, string>;
const publicUrl = z
  .string()
  .url()
  .max(8000)
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === '443')
    );
  }, '请输入不含账号密码的 HTTPS 链接');
const urlInput = z
  .object({
    url: z.string().min(1).max(8000).transform(normalizeImportLink),
    kind: z.enum(['auto', 'web', 'audio', 'video']).default('auto'),
    title: z.string().trim().min(1).max(300).optional(),
    ruleId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,79}$/)
      .optional(),
    audioUrl: publicUrl.optional(),
    transcriptUrl: publicUrl.optional(),
    language: z.union([importLanguageTagSchema, importLanguageSchema]).optional(),
    importRuleId: importRuleIdSchema.optional(),
    contentType: importContentTypeSchema.optional(),
    parsingOptions: importParsingOptionsSchema.optional(),
    collectionId: z.string().min(1).max(160).nullable().optional(),
    translation: translationImportOptionsSchema.optional(),
  })
  .strict();

export function registerIngestionRoutes(route: RegisterRoute, runtime: Runtime) {
  registerImportRuleRoutes(route, runtime);
  route(
    'POST',
    '/imports/video-captions',
    async (r) => {
      const input = z
        .object({
          url: z.string().min(1).max(8000).transform(normalizeImportLink),
          language: importLanguageTagSchema.default('en'),
        })
        .strict()
        .parse(r.body);
      return await probeVideoCaptions(input.url, runtime.dir, {
        language: input.language,
        signal: requestSignal(r),
        timeoutMs: 50000,
      });
    },
    { processingTimeoutMs: 60_000 },
  );
  route('GET', '/parser-rules', () => readParserRules(runtime.dir));
  route('GET', '/parser-rules/export', () => exportParserRules(runtime.dir));
  route('POST', '/parser-rules/import', (r) =>
    importParserRules(runtime.dir, r.body as ParserRuleBundle),
  );
  route('PUT', '/parser-rules/:id', (r) => {
    const input = z
      .object({ rule: z.unknown(), expectedVersion: z.number().int().nonnegative().optional() })
      .parse(r.body);
    const rule = input.rule as ParserRule;
    if (!rule || rule.id !== params(r).id)
      throw new DomainError('validation_error', '规则标识与地址不一致');
    return saveParserRule(runtime.dir, rule, input.expectedVersion);
  });
  route('PATCH', '/parser-rules/:id', (r) =>
    setParserRuleEnabled(
      runtime.dir,
      params(r).id,
      z.object({ enabled: z.boolean() }).parse(r.body).enabled,
    ),
  );
  route('DELETE', '/parser-rules/:id', (r) => {
    removeParserRule(runtime.dir, params(r).id);
    return { removed: true };
  });
  route(
    'POST',
    '/imports/preview',
    async (r) => {
      const input = urlInput.omit({ collectionId: true, translation: true }).parse(r.body);
      return await previewWebImport(runtime, input, {
        signal: requestSignal(r),
        requireImportableLink: true,
      });
    },
    { processingTimeoutMs: 65_000 },
  );
  route('POST', '/imports/url', (r) => {
    const input = urlInput.parse(r.body);
    detectImportLink(runtime, input.url, input.importRuleId);
    if (input.collectionId) runtime.library.getShelf(input.collectionId);
    const jobId = runtime.jobs.enqueue('url_import', input).id;
    markRequestCommitted(r);
    return { jobId };
  });
  route(
    'POST',
    '/imports/ocr',
    async (r) => {
      if (!readModelSettings(runtime.dir).documentParser.apiKey.trim())
        throw new DomainError('validation_error', '请先在设置页配置 MinerU 文档解析服务和 API Key');
      const fields: Record<string, string> = {};
      let uploadFile: string | undefined;
      let originalName: string | undefined;
      try {
        for await (const part of r.parts({ limits: { files: 1, fileSize: 50 * 1024 * 1024 } })) {
          if (part.type === 'file') {
            const extension = extname(part.filename).toLowerCase();
            if (
              part.fieldname !== 'document' ||
              !['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.docx', '.pptx'].includes(extension)
            ) {
              part.file.resume();
              throw new DomainError(
                'validation_error',
                '请选择 PDF、图片、Word 或 PowerPoint 文档',
              );
            }
            const bytes = await readUpload(part.file, requestSignal(r));
            uploadFile = 'ocr-' + randomUUID() + extension;
            originalName = part.filename;
            await writeFile(join(runtime.dir, 'tmp', uploadFile), bytes, {
              mode: 0o600,
              signal: requestSignal(r),
            });
          } else fields[part.fieldname] = String(part.value);
        }
        beginRequestProcessing(r);
        const input = z
          .object({
            url: publicUrl.optional(),
            title: z.string().max(300).optional(),
            collectionId: z.string().max(160).optional(),
            parseMode: z.enum(['auto', 'ocr', 'vlm']).default('auto'),
            language: z
              .string()
              .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/)
              .default('en'),
            translation: z.unknown().optional(),
          })
          .parse(fields);
        if (Boolean(input.url) === Boolean(uploadFile))
          throw new DomainError('validation_error', '请选择上传文档或填写文档链接其中一种方式');
        requestSignal(r).throwIfAborted();
        const task = runtime.store.transaction(() => {
          if (input.collectionId) runtime.library.getShelf(input.collectionId);
          return runtime.jobs.enqueue('ocr_import', {
            ...input,
            collectionId: input.collectionId || null,
            ...(input.translation === undefined
              ? {}
              : { translation: parseTranslationFormField(String(input.translation)) }),
            uploadFile,
            originalName,
          });
        });
        markRequestCommitted(r);
        return { jobId: task.id };
      } catch (error) {
        if (uploadFile) await unlink(join(runtime.dir, 'tmp', uploadFile)).catch(() => undefined);
        throw error;
      }
    },
    { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 30_000 },
  );
}
