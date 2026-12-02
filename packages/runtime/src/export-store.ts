import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import type { ShelfExportOptions, ShelfExportRecord } from '@listening/contracts';
import { DomainError } from '@listening/domain';
import type { Runtime } from './runtime.js';
import type { ExportPart } from './shelf-export-plan.js';
import { decodeStoredExport } from './record-codecs/library.js';
export interface StoredExport extends ShelfExportRecord {
  options: ShelfExportOptions;
  parts: ExportPart[];
  warnings: string[];
}
export function getExport(runtime: Runtime, id: string): StoredExport {
  const value = runtime.store.get('exports', id, decodeStoredExport);
  if (!value) throw new DomainError('not_found', '导出记录不存在', { entityId: id });
  return value;
}
export function exportView(runtime: Runtime, value: StoredExport): ShelfExportRecord {
  const job = runtime.jobs.get(value.jobId);
  const status = job
    ? job.status === 'needs_review'
      ? 'succeeded'
      : job.status === 'draft'
        ? 'queued'
        : job.status
    : value.status;
  return {
    id: value.id,
    shelfId: value.shelfId,
    jobId: value.jobId,
    status,
    title: value.title,
    createdAt: value.createdAt,
    completedAt: ['failed', 'cancelled', 'succeeded'].includes(status)
      ? (value.completedAt ?? job?.updatedAt ?? null)
      : null,
    fileName: value.fileName,
    sizeBytes: value.sizeBytes,
    partCount: value.partCount,
    error: job?.error ?? value.error,
  };
}
export async function deleteExport(runtime: Runtime, id: string) {
  const value = getExport(runtime, id);
  runtime.store.transaction(() => {
    const job = runtime.jobs.get(value.jobId);
    if (job && ['queued', 'running'].includes(job.status)) runtime.jobs.stop(job.id);
    runtime.store.remove('exports', id);
  });
  await rm(join(runtime.dir, 'exports', id + '.zip'), { force: true });
  return { deleted: true };
}
