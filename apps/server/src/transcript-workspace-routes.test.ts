import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
vi.mock('@listening/runtime', async (original) => ({
  ...(await original<typeof import('@listening/runtime')>()),
  localSpeechConfiguration: vi.fn(async () => ({
    configured: false,
    reason: 'fixture-missing',
  })),
  localOcrConfiguration: vi.fn(async () => ({
    configured: true,
    reason: null,
  })),
}));
let built: Awaited<ReturnType<typeof buildServer>> | undefined;
let dir: string | undefined;
afterEach(async () => {
  await built?.server.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'transcript-workspace-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
  return built.runtime.app.createMaterial({ title: 'Fixture', durationMs: 5000, mediaId: 'media' })
    .material.id;
}
it('exposes configuration and measured estimates without returning secrets or calling providers', async () => {
  const id = await setup();
  configureTestModels(dir!, {
    speech: {
      apiKey: 'never-return-this',
      model: 'fixture-speech',
      baseURL: 'https://fixture.invalid',
    },
  });
  const response = await built!.server.inject({
    method: 'GET',
    url: `/api/v1/materials/${id}/transcript-capabilities`,
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().data).toMatchObject({
    ocr: { local: { configured: true }, performance: null },
    speech: { configured: true, model: 'fixture-speech', localConfigured: false },
  });
  expect(response.body).not.toContain('never-return-this');
});
it('rejects a paid engine for automatic region detection', async () => {
  const id = await setup();
  const response = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${id}/subtitle-ocr/detect-region`,
    payload: { engine: 'api' },
  });
  expect(response.statusCode).toBe(400);
});
it('rejects out-of-range and unconfigured ASR before enqueuing any task', async () => {
  const id = await setup();
  const outOfRange = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${id}/align`,
    payload: { transcribe: true, startMs: 0, endMs: 6000 },
  });
  expect(outOfRange.statusCode).toBe(400);
  expect(outOfRange.json().error.message).toContain('范围');
  const unconfigured = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${id}/align`,
    payload: { transcribe: true, startMs: 0, endMs: 4000 },
  });
  expect(unconfigured.statusCode).toBe(422);
  expect(unconfigured.json().error.message).toContain('未配置');
  expect(built!.runtime.jobs.listSummaries()).toHaveLength(0);
});
