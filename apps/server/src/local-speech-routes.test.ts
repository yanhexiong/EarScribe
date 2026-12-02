import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import { withLocalInferenceSlot, localSpeechModelPath } from '@listening/runtime';
import { localSpeechConfiguration } from '@listening/runtime';

vi.mock('@listening/runtime', async (original) => ({
  ...(await original<typeof import('@listening/runtime')>()),
  localSpeechConfiguration: vi.fn(async () => ({
    configured: true,
    reason: null,
  })),
  resolveLocalSpeechModelDirectory: vi.fn(async () => '/fixture-offline-model'),
}));
let built: Awaited<ReturnType<typeof buildServer>>;
let directory: string;
afterEach(async () => {
  await built?.server.close();
  if (directory) await rm(directory, { recursive: true, force: true });
  vi.clearAllMocks();
});
async function setup() {
  directory = await mkdtemp(join(tmpdir(), 'local-speech-routes-'));
  built = await buildServer({ dataDir: directory, serveWeb: false });
  return built.server;
}

it('lists local models without a cloud key, persists the source and never downloads on GET', async () => {
  const server = await setup();
  const response = await server.inject({ method: 'GET', url: '/api/v1/local-speech' });
  expect(response.statusCode).toBe(200);
  expect(response.json().data).toMatchObject({
    downloadSource: 'https://huggingface.co',
    pythonIndex: null,
    ffmpegSource: 'auto',
    runtime: { configured: true },
  });
  expect(response.json().data.models.map((model: { state: string }) => model.state)).toEqual([
    'missing',
    'missing',
  ]);
  expect(built.runtime.jobs.listSummaries()).toHaveLength(0);
  const updated = await server.inject({
    method: 'PATCH',
    url: '/api/v1/local-speech',
    payload: { downloadSource: 'https://hf-mirror.com/' },
  });
  expect(updated.statusCode).toBe(200);
  expect(updated.json().data.downloadSource).toBe('https://hf-mirror.com');
  expect(JSON.parse(await readFile(join(directory, 'local-models.json'), 'utf8'))).toEqual({
    downloadSource: 'https://hf-mirror.com',
    pythonIndex: null,
    ffmpegSource: 'auto',
    inference: { executionPreference: 'auto', selectedProfiles: [] },
  });
  expect(
    (
      await server.inject({
        method: 'PATCH',
        url: '/api/v1/local-speech',
        payload: { downloadSource: 'http://mirror.invalid' },
      })
    ).statusCode,
  ).toBe(400);
});

it('sets a validated Python index and idempotently queues the shared local runtime install', async () => {
  const server = await setup();
  const setting = await server.inject({
    method: 'PUT',
    url: '/api/v1/local-speech/python-index',
    payload: { pythonIndex: 'https://pypi.org/simple/' },
  });
  expect(setting.statusCode).toBe(200);
  expect(setting.json().data.pythonIndex).toBe('https://pypi.org/simple');
  expect(
    (
      await server.inject({
        method: 'PUT',
        url: '/api/v1/local-speech/python-index',
        payload: { pythonIndex: 'https://user:secret@mirror.invalid' },
      })
    ).statusCode,
  ).toBe(400);

  const first = await server.inject({ method: 'POST', url: '/api/v1/local-runtime/install' });
  const second = await server.inject({ method: 'POST', url: '/api/v1/local-runtime/install' });
  expect(first.statusCode).toBe(202);
  expect(second.json().data.jobId).toBe(first.json().data.jobId);
  expect(built.runtime.jobs.get(first.json().data.jobId)).toMatchObject({
    type: 'local_runtime_install',
    status: 'queued',
  });
});

it('queues one explicit resumable model download and supports task cancellation and retry', async () => {
  const server = await setup();
  const post = () =>
    server.inject({ method: 'POST', url: '/api/v1/local-speech/models/small.en/download' });
  const first = await post(),
    second = await post();
  const id = first.json().data.jobId;
  expect(second.json().data.jobId).toBe(id);
  const listed = (await server.inject({ method: 'GET', url: '/api/v1/local-speech' })).json().data;
  expect(listed.models[0]).toMatchObject({ state: 'downloading', downloadJobId: id });
  expect(
    (await server.inject({ method: 'DELETE', url: '/api/v1/local-speech/models/small.en' }))
      .statusCode,
  ).toBe(409);
  const run = built.runtime.jobs.claim()!;
  built.runtime.jobs.update(run.id, { status: 'failed', error: 'fixture offline' }, run.runId);
  expect(
    (await server.inject({ method: 'POST', url: `/api/v1/jobs/${id}/retry` })).statusCode,
  ).toBe(200);
  expect(
    (await server.inject({ method: 'POST', url: `/api/v1/jobs/${id}/cancel` })).statusCode,
  ).toBe(200);
  expect(built.runtime.jobs.getSummary(id)?.status).toBe('cancelled');
  expect((await post()).json().data.jobId).not.toBe(id);
  expect(
    (await server.inject({ method: 'POST', url: '/api/v1/local-speech/models/unknown/download' }))
      .statusCode,
  ).toBe(400);
});

it('deletes partial models only when the inference and model resources are idle', async () => {
  const server = await setup();
  const path = localSpeechModelPath(directory, 'small.en');
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'model.bin.part'), 'partial');
  await withLocalInferenceSlot(
    built.runtime,
    'fixture-asr',
    new AbortController().signal,
    async () => {
      expect(
        (await server.inject({ method: 'DELETE', url: '/api/v1/local-speech/models/small.en' }))
          .statusCode,
      ).toBe(409);
    },
  );
  const response = await server.inject({
    method: 'DELETE',
    url: '/api/v1/local-speech/models/small.en',
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().data.models[0]).toMatchObject({ state: 'missing', downloadedBytes: 0 });
});

it('submits local transcription independently of cloud credentials with validated material ranges', async () => {
  const server = await setup();
  built.runtime.store.put('media', 'fixture-media', {
    id: 'fixture-media',
    filename: 'fixture.wav',
    originalName: 'fixture.wav',
    mimeType: 'audio/wav',
    durationMs: 5000,
    size: 100,
    sha256: 'a'.repeat(64),
    createdAt: new Date().toISOString(),
  });
  const material = built.runtime.app.createMaterial({
    title: 'local-only',
    mediaId: 'fixture-media',
    durationMs: 5000,
  }).material;
  const url = `/api/v1/materials/${material.id}/local-transcription`;
  const payload = { modelId: 'small.en', startMs: 0, endMs: 4000 };
  const response = await server.inject({ method: 'POST', url, payload });
  expect(response.statusCode).toBe(202);
  expect(built.runtime.jobs.get(response.json().data.jobId)).toMatchObject({
    type: 'local_transcribe',
    status: 'queued',
    input: { ...payload, materialId: material.id },
  });
  expect(
    (await server.inject({ method: 'POST', url, payload: { ...payload, endMs: 6000 } })).statusCode,
  ).toBe(400);
  expect(
    (await server.inject({ method: 'POST', url, payload: { ...payload, language: 'zh' } }))
      .statusCode,
  ).toBe(400);
  vi.mocked(localSpeechConfiguration).mockResolvedValueOnce({
    configured: false,
    reason: '请先安装本地环境',
  });
  const missing = await server.inject({ method: 'POST', url, payload });
  expect(missing.statusCode).toBe(422);
  expect(missing.json().error.message).toContain('安装');
});
