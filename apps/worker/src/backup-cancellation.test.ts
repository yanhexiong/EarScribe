import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runtime } from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { JobRunner } from './runner.js';

let runtime: Runtime | undefined;
let dir = '';

afterEach(async () => {
  vi.restoreAllMocks();
  runtime?.store.close();
  runtime = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('aborts backup generation after its job lease is cancelled', async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-backup-cancel-'));
  runtime = await createRuntime(dir);
  const job = runtime.jobs.enqueue('backup', {});
  let signal: AbortSignal | undefined;
  const create = vi
    .spyOn(runtime.backups, 'create')
    .mockImplementation(({ signal: value } = {}) => {
      signal = value;
      return new Promise((_resolve, reject) => {
        value?.addEventListener('abort', () => reject(new Error('操作已取消')), { once: true });
      });
    });

  const running = new JobRunner(runtime).runOnce();
  expect(create).toHaveBeenCalledOnce();
  expect(signal).toBeDefined();
  const options = create.mock.calls[0]![0];
  expect(options?.beforeCommit).toEqual(expect.any(Function));
  runtime.jobs.cancel(job.id);
  expect(() => options?.beforeCommit?.()).toThrow('任务执行权已失效');
  await running;

  expect(signal?.aborted).toBe(true);
  expect(runtime.jobs.get(job.id)?.status).toBe('cancelled');
});
