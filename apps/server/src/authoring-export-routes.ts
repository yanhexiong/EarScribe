import { randomUUID } from 'node:crypto';
import { DomainError } from '@listening/domain';
import {
  deleteExport,
  exportView,
  getExport,
  planShelfExport,
  runtimeRecordDecoders,
  shelfExportSchema,
  componentRequired,
  mediaTool,
  pdfExportAvailable,
  type Runtime,
  type StoredExport,
} from '@listening/runtime';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RouteRegistrar as Route } from './route-adapter.js';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { requestSignal } from './request-scope.js';

const id = (request: FastifyRequest) => (request.params as { id: string }).id;

export function registerShelfExportRoutes(
  route: Route,
  server: FastifyInstance,
  runtime: Runtime,
): void {
  route(
    'POST',
    '/bookshelves/:id/exports/plan',
    (request) => planShelfExport(runtime, id(request), shelfExportSchema.parse(request.body)).plan,
  );
  route('POST', '/bookshelves/:id/exports', async (request) => {
    const options = shelfExportSchema.parse(request.body),
      shelfId = id(request),
      { parts, plan } = planShelfExport(runtime, shelfId, options);
    if (!parts.length) throw new DomainError('validation_error', '没有可导出的已发布单元');
    if (runtime.desktop) {
      if (options.audio.enabled !== false) mediaTool('ffmpeg', runtime.dir);
      if (options.document.format === 'pdf' && !(await pdfExportAvailable(requestSignal(request))))
        componentRequired('pdf-export', 'PDF 讲义导出环境', '安装');
    }
    return runtime.store.transaction(() => {
      const exportId = randomUUID(),
        job = runtime.jobs.enqueue('library_export', { shelfId, exportId });
      const record: StoredExport = {
        id: exportId,
        shelfId,
        jobId: job.id,
        status: 'queued',
        title: options.document.title,
        createdAt: new Date().toISOString(),
        completedAt: null,
        fileName: null,
        sizeBytes: null,
        partCount: parts.length,
        error: null,
        options,
        parts,
        warnings: plan.warnings,
      };
      runtime.store.put('exports', record.id, record);
      return exportView(runtime, record);
    });
  });
  route('GET', '/bookshelves/:id/exports', (request) => {
    runtime.library.getShelf(id(request));
    return runtime.store
      .list('exports', runtimeRecordDecoders.exports)
      .filter((exportRecord) => exportRecord.shelfId === id(request))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((exportRecord) => exportView(runtime, exportRecord));
  });
  server.get('/api/v1/exports/:id/download', async (request, reply) => {
    const record = getExport(runtime, id(request)),
      view = exportView(runtime, record);
    if (view.status !== 'succeeded' || !view.fileName)
      throw new DomainError('invalid_transition', '导出尚未完成');
    return reply
      .type('application/zip')
      .header(
        'Content-Disposition',
        `attachment; filename="dictation.zip"; filename*=UTF-8''${encodeURIComponent(view.fileName)}`,
      )
      .send(createReadStream(join(runtime.dir, 'exports', record.id + '.zip')));
  });
  route('DELETE', '/exports/:id', (request) => deleteExport(runtime, id(request)));
}
