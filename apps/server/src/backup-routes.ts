import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ensureDerivedRebuildJob, runtimeRecordDecoders } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { beginRequestProcessing, requestSignal } from './request-scope.js';
import { failure, params } from './server-route-input.js';
import type { ServerContext } from './server-context.js';

export function registerBackupRoutes(
  route: RouteRegistrar,
  context: ServerContext,
  server: FastifyInstance,
): void {
  const { backups, dir, jobs, store } = context.runtime;
  route('POST', '/backups', () => ({ jobId: jobs.enqueue('backup', {}).id }));
  route('GET', '/backups', () =>
    store
      .list('backups', runtimeRecordDecoders.backups)
      .map((backup) => ({ ...backup, status: 'succeeded', sizeBytes: backup.size }))
      .reverse(),
  );
  route(
    'POST',
    '/restores/validate',
    async (request) => {
      const file = await request.file({ limits: { fileSize: 512 * 1024 * 1024 } });
      if (!file) failure(400, '请上传备份文件');
      const signal = requestSignal(request);
      const abort = () => file!.file.destroy(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      let result;
      try {
        const bytes = await file!.toBuffer();
        beginRequestProcessing(request);
        signal.throwIfAborted();
        result = await backups.validate(bytes, { signal });
      } finally {
        signal.removeEventListener('abort', abort);
      }
      return { ...result, restoreId: result.id, valid: true };
    },
    { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 5 * 60_000 },
  );
  route(
    'POST',
    '/restores/:id/apply',
    async (request) => {
      if ([...context.activity.activeWrites].some((id) => id !== request.id))
        failure(409, '还有保存或导入请求正在进行，请完成后恢复');
      const restored = await backups.apply(params(request).id, { signal: requestSignal(request) });
      ensureDerivedRebuildJob(context.runtime);
      return restored;
    },
    { processingTimeoutMs: 10 * 60_000 },
  );
  server.get('/api/v1/backups/:id/download', async (request, reply) => {
    const record = store.get('backups', params(request).id, runtimeRecordDecoders.backups);
    if (!record) failure(404, '备份不存在');
    return reply
      .type('application/zip')
      .header(
        'Content-Disposition',
        `attachment; filename="listening-${record!.createdAt.slice(0, 10)}.zip"`,
      )
      .send(createReadStream(join(dir, 'backups', record!.filename)));
  });
}
