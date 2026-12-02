import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { defaultModelSettings, saveModelSettings } from '@listening/runtime';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { testMineruConnection } from './document-parser-test-route.js';

const noKey = '尚未配置 MinerU API 密钥。请先填写密钥。';
const invalidKey = 'MinerU API 密钥无效或无权访问。';
const timeout = '连接 MinerU 服务超时，请检查网络后重试。';
const network = '无法连接 MinerU 服务，请检查服务地址和网络。';
const success = '连接成功，MinerU API 密钥有效。';

it('uses an authenticated v4 task lookup and maps missing task to a successful connection', async () => {
  const fetcher = vi.fn(
    async () => new Response('{"code":-60012,"msg":"找不到任务"}', { status: 404 }),
  );
  const result = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    signal: new AbortController().signal,
    fetcher: fetcher as typeof fetch,
    probeId: 'connectivity-test-id',
  });

  expect(result).toEqual({ ok: true, message: success });
  expect(fetcher).toHaveBeenCalledWith(
    'https://mineru.net/api/v4/extract/task/connectivity-test-id',
    expect.objectContaining({
      method: 'GET',
      headers: { authorization: 'Bearer fake-secret', accept: 'application/json' },
      signal: expect.any(AbortSignal),
    }),
  );
});

it.each([401, 403])('maps HTTP %s to an invalid or unauthorized key', async (status) => {
  const result = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    signal: new AbortController().signal,
    fetcher: (async () => new Response('private upstream detail', { status })) as typeof fetch,
  });
  expect(result).toEqual({ ok: false, message: invalidKey });
});

it('distinguishes an unrelated 404 from a missing task response', async () => {
  const result = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    signal: new AbortController().signal,
    fetcher: (async () => new Response('<html>not found</html>', { status: 404 })) as typeof fetch,
  });
  expect(result).toEqual({ ok: false, message: 'MinerU 接口不存在，请检查服务地址。' });
});

it('requires a recognized MinerU success envelope and maps invalid-token business codes', async () => {
  const invalid = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    signal: new AbortController().signal,
    fetcher: (async () =>
      new Response('{"code":"A0202","msg":"token invalid"}', { status: 200 })) as typeof fetch,
  });
  expect(invalid).toEqual({ ok: false, message: 'MinerU API 密钥无效或已过期。' });

  const unknown = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    signal: new AbortController().signal,
    fetcher: (async () =>
      new Response('{"code":-10002,"msg":"bad input"}', { status: 200 })) as typeof fetch,
  });
  expect(unknown).toEqual({ ok: false, message: 'MinerU 服务暂时不可用，请稍后重试。' });

  const accepted = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    signal: new AbortController().signal,
    fetcher: (async () =>
      new Response('{"code":0,"msg":"ok","data":{"task_id":"probe"}}', {
        status: 200,
      })) as typeof fetch,
  });
  expect(accepted).toEqual({ ok: true, message: success });
});

it('returns a Chinese network error without copying exception details', async () => {
  const error = new TypeError('fetch failed', {
    cause: Object.assign(new Error(), { code: 'ENOTFOUND' }),
  });
  const result = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    signal: new AbortController().signal,
    fetcher: (async () => Promise.reject(error)) as typeof fetch,
  });
  expect(result).toEqual({ ok: false, message: network });
  expect(JSON.stringify(result)).not.toContain('fake-secret');
  expect(JSON.stringify(result)).not.toContain('fetch failed');
});

it('distinguishes timeout from client cancellation and reports missing keys locally', async () => {
  const missing = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: '',
    signal: new AbortController().signal,
    fetcher: vi.fn() as typeof fetch,
  });
  expect(missing).toEqual({ ok: false, message: noKey });

  const timedOut = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    timeout: 5,
    signal: new AbortController().signal,
    fetcher: ((_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      })) as typeof fetch,
  });
  expect(timedOut).toEqual({ ok: false, message: timeout });

  const stalledBody = await testMineruConnection({
    baseURL: 'https://mineru.net/api/v4',
    apiKey: 'fake-secret',
    timeout: 5,
    signal: new AbortController().signal,
    fetcher: ((_url, init) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
                once: true,
              });
            },
          }),
        ),
      )) as typeof fetch,
  });
  expect(stalledBody).toEqual({ ok: false, message: timeout });

  const controller = new AbortController();
  controller.abort(new Error('client left'));
  await expect(
    testMineruConnection({
      baseURL: 'https://mineru.net/api/v4',
      apiKey: 'fake-secret',
      signal: controller.signal,
      fetcher: ((_url, init) =>
        init?.signal?.aborted
          ? Promise.reject(init.signal.reason)
          : new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
                once: true,
              });
            })) as typeof fetch,
    }),
  ).rejects.toThrow('client left');
});

it('accepts unsaved parser settings and falls back to saved values without echoing the key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mineru-connection-route-'));
  const { server } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; authorization: string | null }> = [];
  try {
    const settings = defaultModelSettings();
    settings.documentParser = {
      baseURL: 'https://stored.example/api/v4',
      model: 'vlm',
      apiKey: 'stored-fake-secret',
    };
    saveModelSettings(dir, settings);
    globalThis.fetch = (async (url, init) => {
      requests.push({
        url: String(url),
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return new Response('{"code":-60012,"msg":"找不到任务"}', { status: 200 });
    }) as typeof fetch;

    const stored = await server.inject({
      method: 'POST',
      url: '/api/v1/settings/document-parser/test',
      payload: {},
    });
    expect(stored.statusCode).toBe(200);
    expect(stored.json().data).toMatchObject({ ok: true, message: success });
    expect(JSON.stringify(stored.json())).not.toContain('stored-fake-secret');
    expect(requests[0]).toMatchObject({
      url: expect.stringMatching(
        /^https:\/\/stored\.example\/api\/v4\/extract\/task\/connectivity-/u,
      ),
      authorization: 'Bearer stored-fake-secret',
    });

    const unsaved = await server.inject({
      method: 'POST',
      url: '/api/v1/settings/document-parser/test',
      payload: { baseURL: 'https://draft.example/api/v4', apiKey: ' \r\ndraft-fake-secret\r\n ' },
    });
    expect(unsaved.statusCode).toBe(200);
    expect(unsaved.json().data).toMatchObject({ ok: true, message: success });
    expect(JSON.stringify(unsaved.json())).not.toContain('draft-fake-secret');
    expect(requests[1]).toMatchObject({
      url: expect.stringMatching(
        /^https:\/\/draft\.example\/api\/v4\/extract\/task\/connectivity-/u,
      ),
      authorization: 'Bearer draft-fake-secret',
    });

    const blank = await server.inject({
      method: 'POST',
      url: '/api/v1/settings/document-parser/test',
      payload: { apiKey: ' \r\n ' },
    });
    expect(blank.statusCode).toBe(200);
    expect(blank.json().data).toMatchObject({ ok: true, message: success });
    expect(requests[2]?.authorization).toBe('Bearer stored-fake-secret');

    const invalid = await server.inject({
      method: 'POST',
      url: '/api/v1/settings/document-parser/test',
      payload: { baseURL: 'file:///tmp/not-http' },
    });
    expect(invalid.statusCode).toBe(400);
  } finally {
    globalThis.fetch = originalFetch;
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
