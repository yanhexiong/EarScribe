import { afterEach, beforeEach, it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Runtime } from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { createDefaultTextParser } from '@listening/materials';
import { importLocal } from './local-import.js';
let runtime: Runtime;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-local-task-'));
  runtime = await createRuntime(dir);
});
afterEach(async () => {
  runtime.store.close();
  await rm(dir, { recursive: true, force: true });
});
it('does not commit a material when its task is deleted during parsing', async () => {
  runtime.jobs.enqueue('local_import', {
    title: 'Cancel me',
    text: 'A short passage.',
    format: 'text',
  });
  const job = runtime.jobs.claim()!;
  let release!: () => void, entered!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve)),
    started = new Promise<void>((resolve) => (entered = resolve));
  const parser = createDefaultTextParser();
  const pending = importLocal(runtime, job, {
    ...parser,
    parse: async (input) => {
      entered();
      await wait;
      return parser.parse(input);
    },
  });
  await started;
  runtime.jobs.remove(job.id);
  release();
  await expect(pending).rejects.toThrow('执行权');
  expect(runtime.store.readFullSnapshot().materials).toHaveLength(0);
});
it('reuses a successful local result for the same input and creates a new material for changed parameters', async () => {
  runtime.jobs.enqueue('local_import', {
    title: 'First',
    text: 'A short passage.',
    format: 'text',
  });
  let job = runtime.jobs.claim()!;
  const first = await importLocal(runtime, job, createDefaultTextParser());
  runtime.jobs.update(job.id, { status: 'needs_review', output: first }, job.runId);
  runtime.jobs.restart(job.id);
  job = runtime.jobs.claim()!;
  const repeated = await importLocal(runtime, job, createDefaultTextParser());
  expect(repeated.materialId).toBe(first.materialId);
  expect(runtime.store.readFullSnapshot().materials).toHaveLength(1);
  runtime.jobs.update(job.id, { status: 'needs_review' }, job.runId);
  const version = runtime.jobs.get(job.id)!.inputVersion;
  runtime.jobs.restart(job.id, { input: { title: 'Second' }, expectedVersion: version });
  job = runtime.jobs.claim()!;
  const changed = await importLocal(runtime, job, createDefaultTextParser());
  expect(changed.materialId).not.toBe(first.materialId);
  expect(runtime.store.readFullSnapshot().materials.map((material) => material.title)).toEqual([
    'First',
    'Second',
  ]);
});

it('retains local video pictures and removes only their cache when the material is deleted', async () => {
  const { runTool, saveImportAsset, videoSourceView, videoDirectory, deleteMaterial } =
    await import('@listening/runtime');
  const { readFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const { Readable } = await import('node:stream');
  const ffmpeg = (await import('@ffmpeg-installer/ffmpeg')).default;
  const path = join(dir, 'tmp', 'local-video.mp4');
  await runTool(ffmpeg.path, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=black:size=320x180:rate=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440',
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    path,
  ]);
  const asset = await saveImportAsset(
    runtime,
    Readable.from(await readFile(path)),
    'local-video.mp4',
    'video',
  );
  const queued = runtime.jobs.enqueue('local_import', {
    title: 'Local picture',
    mediaKind: 'video',
    mediaUpload: asset.id,
    mediaName: asset.originalName,
  });
  runtime.store.put('importAssets', asset.id, { ...asset, taskId: queued.id });
  const job = runtime.jobs.claim()!;
  const result = await importLocal(runtime, job, createDefaultTextParser());
  expect(runtime.jobs.getProgress(job.id)?.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'prepare-video', label: '整理视频封装', unit: 'seconds' }),
    ]),
  );
  expect(videoSourceView(runtime, result.materialId)).toMatchObject({
    status: 'ready',
    width: 320,
    height: 180,
  });
  const material = runtime.app.getMaterialDetail(result.materialId).material;
  const cache = videoDirectory(runtime, material.id);
  expect(existsSync(cache)).toBe(true);
  deleteMaterial(runtime, material.id);
  expect(existsSync(cache)).toBe(false);
  expect(runtime.store.get('media', material.mediaId!)).toBeDefined();
});
