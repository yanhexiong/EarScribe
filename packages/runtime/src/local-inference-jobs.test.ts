import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createRuntime } from './runtime.js';
import { hasPendingLocalInference } from './local-inference-jobs.js';

const runtimes: Awaited<ReturnType<typeof createRuntime>>[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) runtime.store.close();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it('detects eligible local OCR and ASR work but ignores paid OCR and delayed retries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-local-inference-jobs-'));
  dirs.push(dir);
  const runtime = await createRuntime(dir);
  runtimes.push(runtime);
  const now = new Date().toISOString();

  const paidOcr = runtime.jobs.enqueue('subtitle_ocr', { engine: 'api' });
  const delayedAsr = runtime.jobs.enqueue('local_transcribe', {});
  runtime.jobs.update(delayedAsr.id, {
    nextRunAt: new Date(Date.now() + 60_000).toISOString(),
  });
  expect(hasPendingLocalInference(runtime.store, now)).toBe(false);

  runtime.jobs.enqueue('subtitle_ocr', { engine: 'local_bilingual' });
  expect(hasPendingLocalInference(runtime.store, now)).toBe(true);
  runtime.jobs.cancel(paidOcr.id);
});
