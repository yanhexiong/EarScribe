import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { meterImageRequests } from '../../../scripts/lib/api-audit-meter.js';
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
  vi.unstubAllGlobals();
});
const body = (count: number) =>
  JSON.stringify({
    messages: [
      {
        content: Array.from({ length: count }, () => ({
          type: 'image_url',
          image_url: { url: 'data:image/jpeg;base64,PRIVATE_IMAGE' },
        })),
      },
    ],
  });
it('counts failed sends before fetch, excludes secrets/content, and enforces the paid-call budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'audit-meter-test-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('private upstream detail'))
    .mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  const path = join(dir, 'calls.json');
  const meter = meterImageRequests(path, { images: 3, requests: 2 });
  cleanups.push(meter.restore);
  await expect(
    globalThis.fetch('https://private-provider.test', {
      body: body(2),
      headers: { Authorization: 'Bearer PRIVATE_KEY' },
    }),
  ).rejects.toThrow('private upstream detail');
  await globalThis.fetch('https://private-provider.test', { body: body(1) });
  await expect(
    globalThis.fetch('https://private-provider.test', { body: body(1) }),
  ).rejects.toThrow('budget');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(meter.snapshot()).toMatchObject({ images: 3, requests: 2 });
  const saved = await readFile(path, 'utf8');
  expect(saved).not.toMatch(/PRIVATE|private-provider|upstream|Authorization/);
  expect(JSON.parse(saved).entries[1].status).toBe(200);
});
it('does not count non-image calls as visual model usage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'audit-meter-test-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const fetch = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  const meter = meterImageRequests(join(dir, 'calls.json'), { images: 0, requests: 0 });
  cleanups.push(meter.restore);
  await globalThis.fetch('https://example.test', { body: 'not-json' });
  expect(meter.snapshot()).toMatchObject({ images: 0, requests: 0 });
  expect(fetch).toHaveBeenCalledTimes(1);
});
