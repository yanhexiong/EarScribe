import { it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions, manifestSchema, pointerSchema } from '@listening/contracts';
import { updateFixture } from '../../../tests/helpers/update-feed';
import { validateUpdateHop } from './update-feed';

it('orders semantic versions including numeric prerelease identifiers', () => {
  expect(compareVersions('0.12.0', '0.2.0')).toBeGreaterThan(0);
  expect(compareVersions('1.0.0-rc.10', '1.0.0-rc.2')).toBeGreaterThan(0);
  expect(compareVersions('1.0.0', '1.0.0-rc.3')).toBeGreaterThan(0);
  expect(compareVersions('1.2.3+x', '1.2.3+y')).toBe(0);
});
it('coalesces checks, honors cooldown, revalidates with ETag, and persists skip and snooze', async () => {
  const f = await updateFixture('windows-portable-debug');
  try {
    await Promise.all([f.service.check(true), f.service.check(true)]);
    expect(f.behavior.hits).toBe(2);
    expect(f.service.status.candidate?.tag).toBe(f.tag);
    await f.service.check(true);
    expect(f.behavior.hits).toBe(2);
    f.service.preferences({ skippedVersion: '0.2.0', snoozedUntil: Date.now() + 86400000 });
    const second = f.make();
    expect(second.status.preferences.skippedVersion).toBe('0.2.0');
    f.advance(61000);
    await second.check(true);
    expect(f.behavior.etagHits).toBe(1);
    expect(() => second.download(f.tag)).toThrow();
    expect(() =>
      manifestSchema.parse({ ...f.manifest, assets: [{ ...f.asset, kind: 'portable-zip' }] }),
    ).toThrow();
  } finally {
    await f.close();
  }
});
it.each([403, 429])('respects server backoff for HTTP %i', async (rate) => {
  const f = await updateFixture('web');
  try {
    f.behavior.rate = rate;
    await f.service.check(true);
    expect(f.service.status.error).toBe('rate-limit');
    f.advance(61000);
    await f.service.check(true);
    expect(f.behavior.hits).toBe(1);
    f.advance(30000);
    f.behavior.rate = 0;
    await f.service.check(true);
    expect(f.service.status.phase).toBe('available');
  } finally {
    await f.close();
  }
});
it('only offers release notes for legacy assets and fails closed on inconsistent metadata', async () => {
  const f = await updateFixture('windows-nsis');
  try {
    f.behavior.missing = true;
    await f.service.check(true);
    expect(f.service.status.candidate?.asset).toBeNull();
    f.advance(61000);
    f.behavior.missing = false;
    f.behavior.badManifest = true;
    await f.service.check(true);
    expect(f.service.status.error).toBe('integrity');
  } finally {
    await f.close();
  }
});
it('rejects mismatched bytes from the selected mirror and permits handoff only after verification', async () => {
  const f = await updateFixture('windows-nsis');
  try {
    f.service.preferences({ downloadMirror: 'https://mirror.example.org' });
    await f.service.check(true);
    expect(f.requests.every((url) => !url.includes('mirror.'))).toBe(true);
    f.behavior.corrupt = true;
    f.service.download(f.tag);
    await expect.poll(() => f.service.status.phase).toBe('error');
    expect(f.service.status.error).toBe('integrity');
    expect(existsSync(join(f.dir, f.asset.name))).toBe(false);
    expect(() => f.service.handoff(f.tag)).toThrow();
    f.behavior.corrupt = false;
    f.behavior.delay = 10;
    f.service.download(f.tag);
    await f.service.cancel();
    expect(f.service.status.phase).toBe('available');
    f.service.download(f.tag);
    await expect.poll(() => f.service.status.phase).toBe('verified');
    expect(f.service.handoff(f.tag).manifest.assets[0]).toEqual(f.asset);
    expect(f.requests.at(-1)).toContain('https://mirror.example.org/https://github.com/');
  } finally {
    await f.close();
  }
});
it('validates every redirect and restricts mirror authority to payload transport', () => {
  const source = new URL(
    'https://github.com/yanhexiong/EarScribe/releases/download/v1.0.0/latest.json',
  );
  for (const u of [
    'http://127.0.0.1',
    'https://github.com.evil.test',
    'https://user@github.com',
    'https://api.github.com:8000',
    'https://github.com/another/repo',
  ])
    expect(() => validateUpdateHop(new URL(u), 1, source)).toThrow();
  expect(() =>
    validateUpdateHop(new URL('https://release-assets.githubusercontent.com/file'), 1, source),
  ).not.toThrow();
  expect(pointerSchema.safeParse({}).success).toBe(false);
});
