import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { applyDesktopSetup } from './desktop-setup.js';
import { buildServer } from './server.js';

const preferences = {
  playbackRate: 0.85,
  defaultClozeRatio: 0.15,
  reviewBatchSize: 10,
  autoSave: false,
};
let dir: string;
let built: Awaited<ReturnType<typeof buildServer>> | undefined;

async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'listening-desktop-settings-'));
  vi.stubEnv('LISTENING_CACHE_DIR', join(dir, 'Cache'));
  vi.stubEnv('LISTENING_DESKTOP', '1');
  vi.stubEnv('LISTENING_FFMPEG_BIN', '');
  vi.stubEnv('LISTENING_FFPROBE_BIN', '');
  vi.stubEnv('LISTENING_FFMPEG', '');
  vi.stubEnv('LISTENING_FFPROBE', '');
  vi.stubEnv('Path', dir);
  vi.stubEnv('LOCALAPPDATA', dir);
  vi.stubEnv('USERPROFILE', dir);
  return (built = await buildServer({
    dataDir: dir,
    desktop: true,
    initialPreferences: preferences,
    serveWeb: false,
  }));
}

afterEach(async () => {
  await built?.server.close();
  built = undefined;
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('creates a ready empty desktop store, seeds once, hides paths from forwarded clients and preserves an existing preference', async () => {
  const { server, runtime } = await setup();
  expect(runtime.jobs.listSummaries()).toEqual([]);
  const headers = { host: '127.0.0.1:10085' };
  const settings = () => built!.server.inject({ url: '/api/v1/settings', headers });
  expect((await settings()).json().data).toMatchObject({
    preferences,
    desktop: { dataDirectory: dir },
  });
  const forwarded = await server.inject({
    url: '/api/v1/settings',
    headers: { ...headers, 'x-forwarded-for': '192.0.2.2' },
  });
  expect(forwarded.json().data).not.toHaveProperty('desktop');
  await server.close();
  built = await buildServer({
    dataDir: dir,
    desktop: true,
    serveWeb: false,
    initialPreferences: { ...preferences, playbackRate: 1.25 },
  });
  expect((await settings()).json().data.preferences).toEqual(preferences);
});

it('queues a checked component once and rejects audio import while text input remains usable', async () => {
  const { server, runtime } = await setup();
  const action = { id: 'setup-action-probe', media: true, localRuntime: false };
  await applyDesktopSetup(runtime, { ...action, id: 'setup-without-install', media: false });
  expect(runtime.jobs.listSummaries()).toEqual([]);
  await applyDesktopSetup(runtime, action);
  const job = runtime.jobs.listSummaries()[0];
  expect(job).toMatchObject({ type: 'component_install', status: 'queued' });
  runtime.jobs.stop(job.id);
  await applyDesktopSetup(runtime, action);
  expect(runtime.jobs.listSummaries()).toHaveLength(1);
  const boundary = 'component-test';
  const response = await server.inject({
    method: 'POST',
    url: '/api/v1/imports/local',
    headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
    payload: `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="fixture.wav"\r\nContent-Type: audio/wav\r\n\r\nfixture\r\n--${boundary}--\r\n`,
  });
  expect(response.statusCode).toBe(400);
  expect(response.json().error.details).toMatchObject({
    componentId: 'ffmpeg',
    settingsPath: '/settings#components',
  });
  const manual = await server.inject({
    method: 'POST',
    url: '/api/v1/materials/import',
    headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
    payload: `--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\nA sentence for practice.\r\n--${boundary}--\r\n`,
  });
  expect(manual.statusCode).toBe(200);
  expect(manual.json().data.materialId).toEqual(expect.any(String));
});
