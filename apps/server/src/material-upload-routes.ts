import {
  prepareDocument,
  requireMediaTools,
  saveMediaFromPath,
  toSegments,
  type StoredMedia,
} from '@listening/runtime';
import type { ParsedDocument, TextDocumentInputFormat } from '@listening/materials';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { RouteRegistrar } from './route-adapter.js';
import {
  beginRequestProcessing,
  markRequestCommitted,
  readUpload,
  requestSignal,
} from './request-scope.js';
import { failure, params } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import { enqueueTranslationImport, parseTranslationFormField } from './acquisition-translation.js';

export function registerMaterialUploadRoutes(route: RouteRegistrar, context: ServerContext): void {
  const { app, dir, store } = context.runtime;
  route(
    'POST',
    '/materials/import',
    async (request) => {
      const signal = requestSignal(request);
      const fields: Record<string, string> = {};
      let media: StoredMedia | undefined;
      let stagedMedia: { path: string; filename: string } | undefined;
      let doc: { bytes: Buffer; filename: string; mimeType: string } | undefined;
      try {
        for await (const part of request.parts()) {
          if (part.type === 'file') {
            if (part.fieldname === 'audio') {
              if (context.runtime.desktop) {
                try {
                  requireMediaTools(dir);
                } catch (error) {
                  part.file.resume();
                  throw error;
                }
              }
              if (stagedMedia) {
                part.file.resume();
                failure(400, '每次只能上传一个音频文件');
              }
              const path = join(dir, 'tmp', randomUUID() + extname(part.filename));
              stagedMedia = { path, filename: part.filename };
              await pipeline(part.file, createWriteStream(path, { mode: 0o600 }), { signal });
              if (part.file.truncated) failure(413, '媒体超过 256 MB 上限');
            } else if (part.fieldname === 'document') {
              doc = {
                bytes: await readUpload(part.file, signal),
                filename: part.filename,
                mimeType: part.mimetype,
              };
            } else {
              part.file.resume();
            }
          } else fields[part.fieldname] = String(part.value);
        }
        beginRequestProcessing(request);
        const translation = parseTranslationFormField(fields.translation);
        const collectionId = fields.collectionId?.trim();
        if (collectionId) context.runtime.library.getShelf(collectionId);
        if (!stagedMedia && !doc && !fields.text) failure(400, '请提供音频或文字材料');
        const input = doc
          ? {
              content: doc.bytes,
              format: 'auto' as const,
              filename: doc.filename,
              mimeType: doc.mimeType,
            }
          : {
              content: fields.text ?? '',
              format: (fields.format ?? 'text') as TextDocumentInputFormat,
            };
        let parsed: ParsedDocument | undefined;
        if (doc || fields.text?.trim()) parsed = await context.parser.parse(input);
        if (parsed && !parsed.text.trim())
          failure(
            400,
            parsed.warnings.map((warning) => warning.message).join('；') ||
              '无法提取正文，请提供带文字层的文档',
          );
        const commitDocument = parsed
          ? await prepareDocument(
              context.runtime,
              parsed,
              doc ? { bytes: doc.bytes, filename: doc.filename } : undefined,
            )
          : undefined;
        // Parse before publishing the media record: cancelling a slow document parse
        // must not leave an unreferenced audio record behind.
        if (stagedMedia)
          media = await saveMediaFromPath(
            dir,
            store,
            stagedMedia.path,
            stagedMedia.filename,
            () => signal.throwIfAborted(),
            signal,
          );
        const detail = store.transaction(() => {
          signal.throwIfAborted();
          const created = app.createMaterial({
            title: fields.title?.trim() || doc?.filename || media?.originalName || '未命名材料',
            mediaId: media?.id,
            durationMs: media?.durationMs,
            initialText: parsed?.text,
            initialSegments: parsed ? toSegments(parsed) : undefined,
          });
          if (collectionId)
            context.runtime.library.attachImportedMaterial(collectionId, created.material.id);
          if (created.revision) commitDocument?.(created.revision.id);
          const translationJobId =
            created.revision && translation
              ? enqueueTranslationImport(context.runtime, created.revision.id, translation)
              : undefined;
          return { created, translationJobId };
        });
        markRequestCommitted(request);
        return {
          materialId: detail.created.material.id,
          revisionId: detail.created.revision?.id,
          warnings: parsed?.warnings ?? [],
          document: parsed,
          ...(detail.translationJobId ? { translationJobId: detail.translationJobId } : {}),
        };
      } finally {
        if (stagedMedia) await rm(stagedMedia.path, { force: true }).catch(() => {});
      }
    },
    { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 120_000 },
  );
  route(
    'POST',
    '/materials/:id/media',
    async (request) => {
      const { app, dir, store } = context.runtime;
      const detail = app.getMaterialDetail(params(request).id);
      if (detail.material.mediaId) failure(409, '这份材料已有音频，请创建新材料以保留历史版本');
      if (context.runtime.desktop) requireMediaTools(dir);
      const part = await request.file({ limits: { fileSize: 256 * 1024 * 1024 } });
      if (!part) failure(400, '请选择音频文件');
      const signal = requestSignal(request);
      const stagedPath = join(dir, 'tmp', randomUUID() + extname(part!.filename));
      try {
        await pipeline(part!.file, createWriteStream(stagedPath, { mode: 0o600 }), { signal });
        if (part!.file.truncated) failure(413, '媒体超过 256 MB 上限');
        beginRequestProcessing(request);
        const media = await saveMediaFromPath(
          dir,
          store,
          stagedPath,
          part!.filename,
          () => signal.throwIfAborted(),
          signal,
        );
        const material = app.attachMaterialMedia(params(request).id, {
          mediaId: media.id,
          durationMs: media.durationMs,
        });
        markRequestCommitted(request);
        return material;
      } finally {
        await rm(stagedPath, { force: true }).catch(() => {});
      }
    },
    { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 120_000 },
  );
}
