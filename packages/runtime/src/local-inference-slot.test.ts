import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { Runtime } from './runtime.js';
import { localInferenceBusy, withLocalInferenceSlot } from './local-inference-slot.js';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';

let directory: string;
let runtimes: Runtime[] = [];
afterEach(async () => {
  for (const r of runtimes) r.store.close();
  runtimes = [];
  if (directory) await rm(directory, { recursive: true, force: true });
});
async function setup() {
  directory = await mkdtemp(join(tmpdir(), 'local-slot-'));
  const a = await createRuntime(directory),
    b = await createRuntime(directory);
  runtimes.push(a, b);
  return [a, b] as const;
}

it('serializes independent SQLite connections and cancelled waiting work never interrupts the holder', async () => {
  const [a, b] = await setup();
  let release!: () => void;
  const held = withLocalInferenceSlot(
    a,
    'ocr',
    new AbortController().signal,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await vi.waitFor(() => expect(localInferenceBusy(b)).toBe(true));
  const queued = vi.fn(),
    work = vi.fn(async () => 'must not run');
  const cancelled = new AbortController();
  const waiting = withLocalInferenceSlot(b, 'asr', cancelled.signal, work, queued);
  const assertion = expect(waiting).rejects.toThrow();
  await vi.waitFor(() => expect(queued).toHaveBeenCalledOnce());
  cancelled.abort();
  await assertion;
  expect(work).not.toHaveBeenCalled();
  expect(localInferenceBusy(a)).toBe(true);
  release();
  await held;
  expect(localInferenceBusy(b)).toBe(false);
});

it('keeps another heavy local task queued across runners and lets nonlocal jobs proceed', async () => {
  const [a, b] = await setup();
  const ocr = a.jobs.enqueue('subtitle_ocr', { engine: 'local_bilingual' });
  const asr = a.jobs.enqueue('local_transcribe', { modelId: 'small.en' });
  const first = a.jobs.claim()!;
  expect([ocr.id, asr.id]).toContain(first.id);
  const waitingId = first.id === ocr.id ? asr.id : ocr.id;
  expect(b.jobs.claim()).toBeUndefined();
  const other = a.jobs.enqueue('fixture-other', {});
  expect(b.jobs.claim()?.id).toBe(other.id);
  a.jobs.stop(first.id);
  expect(b.jobs.claim()?.id).toBe(waitingId);
});

it('does not claim background local work while a page preview owns the shared resource', async () => {
  const [a, b] = await setup();
  const task = b.jobs.enqueue('local_transcribe', { modelId: 'small.en' });
  await withLocalInferenceSlot(a, 'preview', new AbortController().signal, async () => {
    expect(b.jobs.claim()).toBeUndefined();
    expect(b.jobs.getSummary(task.id)?.status).toBe('queued');
  });
  expect(b.jobs.claim()?.id).toBe(task.id);
});

it('releases a failed operation and recovers only expired abandoned slots', async () => {
  const [a, b] = await setup();
  await expect(
    withLocalInferenceSlot(a, 'failure', new AbortController().signal, async () => {
      throw new Error('fixture');
    }),
  ).rejects.toThrow('fixture');
  expect(localInferenceBusy(b)).toBe(false);
  a.store.put('localInference', 'cpu', {
    token: 'dead',
    owner: 'abandoned',
    expiresAt: Date.now() - 1,
  });
  await withLocalInferenceSlot(b, 'next', new AbortController().signal, async () => {
    expect(localInferenceBusy(a)).toBe(true);
  });
  expect(localInferenceBusy(a)).toBe(false);
});

it('rejects malformed lease data at the persistence boundary', async () => {
  const [a, b] = await setup();
  a.store.put('localInference', 'cpu', {
    token: 'valid',
    owner: 'test',
    expiresAt: Date.now() + 60_000,
  });
  a.store.db
    .prepare(
      "UPDATE records SET json=json_set(json,'$.expiresAt','invalid') WHERE collection='localInference' AND id='cpu'",
    )
    .run();
  expect(() => localInferenceBusy(b)).toThrow('记录 localInference/cpu');
});
