import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runtime } from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { JobRunner } from './runner.js';
import { fetchVideo } from './subtitle-ocr.js';
vi.mock('./subtitle-ocr.js', async (original) => ({
  ...(await original<object>()),
  fetchVideo: vi.fn(),
}));
let runtime: Runtime | undefined;
let dir: string;
afterEach(async () => {
  runtime?.store.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
it('finishes the download step before timeline verification and leaves no running step on success', async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-picture-progress-'));
  runtime = await createRuntime(dir);
  const job = runtime.jobs.enqueue('video_fetch', { materialId: 'fixture' });
  vi.mocked(fetchVideo).mockImplementation(async (_runtime, _job, progress) => {
    progress('download', '下载低分辨率画面');
    await new Promise<void>((resolve) => setImmediate(resolve));
    progress('verify', '校验音视频时间轴');
    expect(runtime!.jobs.getProgress(job.id)?.steps[0]).toMatchObject({
      key: 'download',
      status: 'completed',
      finishedAt: expect.any(String),
    });
    return { materialId: 'fixture', status: 'ready' } as Awaited<ReturnType<typeof fetchVideo>>;
  });
  await new JobRunner(runtime).runOnce();
  expect(runtime.jobs.get(job.id)?.status).toBe('succeeded');
  expect(runtime.jobs.getProgress(job.id)?.steps.map((step) => step.status)).toEqual([
    'completed',
    'completed',
  ]);
});
