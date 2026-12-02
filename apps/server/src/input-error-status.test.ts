import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-input-errors-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
});

afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function postBackup(bytes: Uint8Array) {
  const form = new FormData();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  form.append('file', new Blob([copy.buffer]), 'backup.zip');
  const request = new Request('http://localhost/api/v1/restores/validate', {
    method: 'POST',
    body: form,
  });
  return built.server.inject({
    method: 'POST',
    url: '/api/v1/restores/validate',
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}

async function zipWithManifest(manifest: unknown) {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest));
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('HTTP input error statuses', () => {
  it('returns Chinese 400 responses for malformed ZIP, missing manifest, and incomplete state arrays', async () => {
    const malformedZip = await postBackup(Buffer.from('not a zip'));
    expect(malformedZip.statusCode).toBe(400);
    expect(malformedZip.json().error).toMatchObject({ code: 'validation_error' });
    expect(malformedZip.json().error.message).toContain('ZIP');

    const missingManifestZip = new JSZip();
    missingManifestZip.file('readme.txt', 'not a backup');
    const missingManifest = await postBackup(
      await missingManifestZip.generateAsync({ type: 'nodebuffer' }),
    );
    expect(missingManifest.statusCode).toBe(400);
    expect(missingManifest.json().error.message).toContain('manifest.json');

    const incompleteManifest = await postBackup(
      await zipWithManifest({
        schemaVersion: 1,
        createdAt: '2026-10-30T00:00:00.000Z',
        snapshot: {
          schemaVersion: 1,
          state: { schemaVersion: 1, learners: [], translations: [] },
          records: [],
        },
        assets: [],
      }),
    );
    expect(incompleteManifest.statusCode).toBe(400);
    expect(incompleteManifest.json().error.message).toContain('清单');
    expect(built.runtime.store.list('restores')).toHaveLength(0);
  });

  it('keeps storage failures as sanitized 500 responses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(built.runtime.backups, 'validate').mockRejectedValueOnce(
      new Error('synthetic archive disk failure'),
    );
    const response = await postBackup(Buffer.from('synthetic archive'));
    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('internal_error');
    expect(response.body).not.toContain('synthetic archive disk failure');
  });

  it('keeps malformed persisted proxy settings as a 500 error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await writeFile(join(dir, 'network.json'), '{');
    const response = await built.server.inject('/api/v1/network-proxy');
    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('internal_error');
    expect(response.body).not.toContain('network.json');
  });

  it('maps invalid proxy URLs to 400 and stale proxy or text config versions to 409', async () => {
    const invalidProxy = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: { expectedVersion: 1, enabled: true, url: 'ftp://proxy.example:21' },
    });
    expect(invalidProxy.statusCode).toBe(400);
    expect(invalidProxy.json().error.code).toBe('validation_error');
    expect(invalidProxy.json().error.message).toContain('代理协议');

    const savedProxy = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: { expectedVersion: 1, enabled: true, url: 'http://127.0.0.1:1' },
    });
    expect(savedProxy.statusCode).toBe(200);
    const staleProxy = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: { expectedVersion: 1, enabled: false, url: '' },
    });
    expect(staleProxy.statusCode).toBe(409);
    expect(staleProxy.json().error.code).toBe('conflict');

    const staleTextConfig = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: { expectedVersion: 2, splitOnCommas: true, rules: [] },
    });
    expect(staleTextConfig.statusCode).toBe(409);
    expect(staleTextConfig.json().error.code).toBe('conflict');
  });

  it('rejects FTP provider URLs in Chinese and rejects invalid caption languages before network access', async () => {
    const ftpProvider = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers',
      payload: {
        name: 'Invalid URL',
        protocol: 'openai-chat',
        baseURL: 'ftp://provider.example/v1',
        models: [],
      },
    });
    expect(ftpProvider.statusCode).toBe(400);
    expect(ftpProvider.json().error.code).toBe('validation_error');
    expect(ftpProvider.json().error.message).toContain('HTTP 或 HTTPS');

    const invalidLanguage = await built.server.inject({
      method: 'POST',
      url: '/api/v1/imports/video-captions',
      payload: { url: 'https://127.0.0.1/video', language: 'x' },
    });
    expect(invalidLanguage.statusCode).toBe(400);
    expect(invalidLanguage.json().error.code).toBe('validation_error');
    expect(invalidLanguage.json().error.message).toContain('字幕语言格式无效');
  });
});
