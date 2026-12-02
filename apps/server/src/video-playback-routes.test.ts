import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { videoDirectory } from '@listening/runtime';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';

let built: Awaited<ReturnType<typeof buildServer>> | undefined;
let dir: string | undefined;
afterEach(async () => {
  await built?.server.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function setup(extension: '.mp4' | '.webm' = '.mp4') {
  dir = await mkdtemp(join(tmpdir(), 'workspace-video-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
  const material = built.runtime.app.createMaterial({ title: 'Video', durationMs: 5000 }).material;
  const cache = videoDirectory(built.runtime, material.id);
  await mkdir(cache, { recursive: true });
  const filename = `fixture${extension}`;
  await writeFile(join(cache, filename), '0123456789');
  built.runtime.store.put('videoSources', material.id, {
    materialId: material.id,
    filename,
    width: 320,
    height: 180,
    durationMs: 5000,
    sourceUrl: null,
  });
  return `/api/v1/materials/${material.id}/video-source/playback`;
}
it('streams the same cached picture file with browser seek and suffix byte ranges', async () => {
  const url = await setup();
  const whole = await built!.server.inject({ method: 'GET', url });
  expect(whole.statusCode).toBe(200);
  expect(whole.headers['content-type']).toContain('video/mp4');
  expect(whole.headers['accept-ranges']).toBe('bytes');
  expect(whole.body).toBe('0123456789');
  for (const [range, text, contentRange] of [
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=8-', '89', 'bytes 8-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
  ]) {
    const result = await built!.server.inject({ method: 'GET', url, headers: { range } });
    expect(result.statusCode).toBe(206);
    expect(result.body).toBe(text);
    expect(result.headers['content-range']).toBe(contentRange);
  }
  for (const range of ['bytes=-', 'bytes=-0', 'bytes=10-', 'bytes=5-2', 'bytes=0-1,3-4']) {
    const result = await built!.server.inject({ method: 'GET', url, headers: { range } });
    expect(result.statusCode).toBe(416);
    expect(result.headers['content-range']).toBe('bytes */10');
  }
});
it('serves WebM remuxes with a matching browser content type', async () => {
  const url = await setup('.webm');
  const result = await built!.server.inject({ method: 'GET', url });
  expect(result.statusCode).toBe(200);
  expect(result.headers['content-type']).toContain('video/webm');
  expect(result.headers['accept-ranges']).toBe('bytes');
});
it('returns a Chinese missing-picture error instead of an unusable video stream', async () => {
  const url = await setup();
  await rm(videoDirectory(built!.runtime, url.split('/')[4]!), { recursive: true });
  const result = await built!.server.inject({ method: 'GET', url });
  expect(result.statusCode).toBe(404);
  expect(result.json().error.message).toContain('重新下载');
});
