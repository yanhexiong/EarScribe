import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createRuntime, type BackupRecord, type Runtime } from '@listening/runtime';
import { JobRunner } from '../apps/worker/src/runner.js';
import { runAuditTask } from './run-audit-task.js';

let runtime: Runtime | undefined;
let directory: string | undefined;
afterEach(async () => {
  runtime?.store.close();
  runtime = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

it('lets the requested task run when a startup derived rebuild yields', async () => {
  directory = await mkdtemp(join(tmpdir(), 'listening-audit-task-'));
  runtime = await createRuntime(directory);
  const background = runtime.jobs.listSummaries().find((task) => task.type === 'derived_rebuild');
  if (!background) throw new Error('Expected createRuntime to schedule stale projections');
  const target = runtime.jobs.enqueue('backup', {});
  const backup: BackupRecord = {
    id: 'synthetic-backup',
    filename: 'synthetic-backup.zip',
    createdAt: new Date().toISOString(),
    size: 0,
    downloadUrl: '/api/v1/backups/synthetic-backup/download',
  };
  const create = vi.spyOn(runtime.backups, 'create').mockResolvedValue(backup);

  const completed = await runAuditTask(runtime, new JobRunner(runtime), target.id);

  expect(completed.id).toBe(target.id);
  expect(completed.status).toBe('succeeded');
  expect(create).toHaveBeenCalledOnce();
  const deferred = runtime.jobs.get(background.id);
  expect(deferred?.status).toBe('queued');
  expect(deferred?.stage).toBe('等待其他处理任务');
});
