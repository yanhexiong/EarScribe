import type { RouteRegistrar as Route } from './route-adapter.js';
import type { FastifyRequest } from 'fastify';
import { extname } from 'node:path';
import { createDefaultTextParser } from '@listening/materials';
import {
  configuredTextParser,
  prepareDocument,
  toSegments,
  type Runtime,
} from '@listening/runtime';
import { DomainError } from '@listening/domain';
import {
  beginRequestProcessing,
  markRequestCommitted,
  readUpload,
  requestSignal,
} from './request-scope.js';
import {
  enqueueTranslationImport,
  parseKeepTranslationsFormField,
  parseTranslationFormField,
} from './acquisition-translation.js';

export function registerTranscriptImportRoutes(route: Route, runtime: Runtime) {
  route(
    'POST',
    '/materials/:id/transcript',
    async (r) => {
      const id = (r.params as { id: string }).id;
      const before = runtime.app.getMaterialDetail(id);
      let bytes: Uint8Array | undefined;
      let filename = '';
      let text = '';
      const fields: Record<string, string> = {};
      for await (const part of r.parts({ limits: { files: 1, fileSize: 50 * 1024 * 1024 } })) {
        if (part.type === 'file') {
          filename = part.filename;
          if (
            part.fieldname !== 'document' ||
            !['.srt', '.vtt', '.ass', '.ssa', '.txt'].includes(extname(filename).toLowerCase())
          ) {
            part.file.resume();
            throw new DomainError('validation_error', '请选择 SRT、VTT、ASS/SSA 字幕或 TXT 原文');
          }
          bytes = await readUpload(part.file, requestSignal(r));
        } else fields[part.fieldname] = String(part.value);
      }
      beginRequestProcessing(r);
      text = fields.text ?? '';
      const translation = parseTranslationFormField(fields.translation);
      const keepTranslations = parseKeepTranslationsFormField(fields.keepTranslations);
      if (!bytes && !text.trim()) throw new DomainError('validation_error', '请上传字幕或粘贴原文');
      if (fields.expectedRevisionId !== (before.material.currentRevisionId ?? ''))
        throw new DomainError('conflict', '原文版本已变化，请刷新后再补充字幕');
      const parser = configuredTextParser(runtime, createDefaultTextParser());
      const document = await parser.parse(
        bytes ? { content: bytes, filename, format: 'auto' } : { content: text, format: 'auto' },
      );
      if (!document.text.trim() || !document.segments.length)
        throw new DomainError('validation_error', '字幕没有可解析的原文，请检查文件格式');
      if (
        before.material.durationMs !== null &&
        document.segments.some(
          (s) => s.timeEndMs !== null && s.timeEndMs > before.material.durationMs! + 100,
        )
      )
        throw new DomainError(
          'validation_error',
          '字幕时间超过音频时长，请确认字幕与视频是同一期内容',
        );
      const commit = await prepareDocument(
        runtime,
        document,
        bytes ? { bytes, filename } : undefined,
      );
      const result = runtime.store.transaction(() => {
        requestSignal(r).throwIfAborted();
        const latest = runtime.app.getMaterialDetail(id);
        if (
          latest.material.currentRevisionId !== before.material.currentRevisionId ||
          latest.revision?.version !== before.revision?.version
        )
          throw new DomainError('conflict', '原文版本已变化，请刷新后再补充字幕');
        const revision = runtime.app.createRevision(id, {
          rawText: document.originalText ?? document.text,
          correctedText: document.text,
          transcriptKind: 'provided',
          keepTranslations,
          status: 'needs_review',
          segments: toSegments(document),
        });
        commit(revision.id);
        const translationJobId = translation
          ? enqueueTranslationImport(runtime, revision.id, translation)
          : undefined;
        return {
          revisionId: revision.id,
          warnings: document.warnings.map((warning) => warning.message),
          ...(translationJobId ? { translationJobId } : {}),
        };
      });
      markRequestCommitted(r);
      return result;
    },
    { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 120_000 },
  );
}
