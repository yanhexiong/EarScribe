import { ASSET_TICKET_QUERY } from './companion-tickets.js';
import { extname, join } from 'node:path';
import { rm } from 'node:fs/promises';
import { addAbortSignal } from 'node:stream';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import {
  beginRequestProcessing,
  markRequestCommitted,
  openRequestScope,
  requestSignal,
} from './request-scope.js';
import {
  videoFrame,
  videoSourceView,
  configuredTaskDiagnosticSanitizer,
  type Runtime,
  saveImportAsset,
  removeImportAsset,
  requireMediaTools,
} from '@listening/runtime';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RouteRegistrar as Route } from './route-adapter.js';
import { publicTask, VISIBLE_CHECKPOINTS } from './task-routes.js';

const id = (request: FastifyRequest) => (request.params as { id: string }).id;

export function registerVideoSourceRoutes(
  route: Route,
  server: FastifyInstance,
  runtime: Runtime,
  cleanupVideoUpload: (path: string) => Promise<void> = (path) => rm(path, { force: true }),
): void {
  route('GET', '/materials/:id/video-source', (request) => videoSourceView(runtime, id(request)));
  route('POST', '/materials/:id/video-source/fetch', (request) => {
    if (runtime.desktop) requireMediaTools(runtime.dir);
    return runtime.store.transaction(() => {
      const view = videoSourceView(runtime, id(request));
      if (view.status === 'downloading')
        return publicTask(
          runtime.jobs.getWithCheckpoints(view.fetchJobId!, VISIBLE_CHECKPOINTS)!,
          configuredTaskDiagnosticSanitizer(runtime.dir),
        );
      if (view.status !== 'downloadable')
        throw new DomainError('validation_error', view.reason ?? '画面已准备好，无需重复下载');
      return publicTask(runtime.jobs.enqueue('video_fetch', { materialId: id(request) }));
    });
  });
  route(
    'POST',
    '/materials/:id/video-source/upload',
    async (request) => {
      const materialId = id(request);
      runtime.app.getMaterialDetail(materialId);
      if (runtime.desktop) requireMediaTools(runtime.dir);
      let stagedAsset: Awaited<ReturnType<typeof saveImportAsset>> | undefined;
      let committed = false;
      try {
        for await (const part of request.parts({
          limits: { files: 1, fileSize: 256 * 1024 * 1024 },
        })) {
          if (part.type !== 'file') continue;
          if (
            part.fieldname !== 'video' ||
            !['.mp4', '.webm', '.mkv', '.mov', '.avi', '.m4v'].includes(
              extname(part.filename).toLowerCase(),
            )
          ) {
            part.file.resume();
            throw new DomainError(
              'validation_error',
              '请选择 MP4、WebM、MKV、MOV、AVI 或 M4V 视频',
            );
          }
          addAbortSignal(requestSignal(request), part.file);
          stagedAsset = await saveImportAsset(runtime, part.file, part.filename, 'video');
          if (part.file.truncated)
            throw new DomainError('validation_error', '视频超过 256 MB 上限');
        }
        if (!stagedAsset) throw new DomainError('validation_error', '请上传 video 文件');
        beginRequestProcessing(request);
        requestSignal(request).throwIfAborted();
        runtime.store.transaction(() => {
          const task = runtime.jobs.enqueue('video_fetch', { materialId });
          runtime.store.put('importAssets', stagedAsset!.id, {
            ...stagedAsset,
            taskId: task.id,
          });
          runtime.jobs.checkpoint(task.id, 'videoUploadAssetId', stagedAsset!.id);
        });
        committed = true;
        markRequestCommitted(request);
        return videoSourceView(runtime, materialId);
      } finally {
        if (stagedAsset && !committed) {
          const stagedPath = join(runtime.dir, 'imports', stagedAsset.filename);
          await cleanupVideoUpload(stagedPath).catch(() => {});
          await removeImportAsset(runtime, stagedAsset.id).catch(() => {});
        }
      }
    },
    { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 95_000 },
  );
  server.get('/api/v1/materials/:id/video-source/frame', async (request, reply) => {
    const scope = openRequestScope(request, reply, { processingTimeoutMs: 30_000 });
    try {
      const query = z
        .object({
          atMs: z.coerce.number().int().nonnegative(),
          width: z.coerce.number().int().min(16).max(1920).default(960),
          [ASSET_TICKET_QUERY]: z.string().optional(),
        })
        .strict()
        .parse(request.query);
      return reply
        .type('image/jpeg')
        .header('Cache-Control', 'private, max-age=60')
        .send(
          await videoFrame(runtime, id(request), query.atMs, query.width, undefined, scope.signal),
        );
    } finally {
      scope.close();
    }
  });
}
