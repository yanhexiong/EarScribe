import { afterEach, expect, it, vi } from 'vitest';
import { ApiTransport, normalizeServerUrl } from './transport';
import { testConnection } from './connection';

afterEach(() => vi.unstubAllGlobals());
const token = 'sample-only-fixture-1234567890abcdef';

it('resolves the same-origin default and sends JSON or multipart with appropriate headers', async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ data: { ok: true } }),
  );
  vi.stubGlobal('fetch', fetcher);
  const transport = new ApiTransport();
  expect(transport.resolveMediaUrl('m-01')).toBe('/api/v1/media/m-01');
  await expect(transport.request('/items', { method: 'POST', body: '{}' })).resolves.toEqual({
    ok: true,
  });
  const form = new FormData();
  form.set('title', 'fixture');
  await transport.request('/items', { method: 'POST', body: form });
  expect(fetcher.mock.calls[0]?.[0]).toBe('/api/v1/items');
  expect(new Headers(fetcher.mock.calls[0]?.[1].headers).get('Content-Type')).toBe(
    'application/json',
  );
  expect(new Headers(fetcher.mock.calls[1]?.[1].headers).has('Content-Type')).toBe(false);
});

it('restricts bearer to the configured server and pairs media and file URLs without exposing it', async () => {
  const fetcher = vi.fn(async (url: string, init: RequestInit) =>
    url.endsWith('/asset-ticket')
      ? Response.json({
          data: { ticket: JSON.parse(String(init.body)).kind, expiresAt: Date.now() + 1_200_000 },
        })
      : Response.json({ data: { ok: true } }),
  );
  vi.stubGlobal('fetch', fetcher);
  const transport = new ApiTransport({ baseUrl: 'https://test.example/', token });
  await Promise.all([transport.request('/materials'), transport.request('/stats')]);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/asset-ticket'))).toHaveLength(1);
  expect(
    fetcher.mock.calls.every(
      ([url, init]) =>
        url.startsWith('https://test.example/api/v1/') &&
        new Headers(init.headers).get('Authorization') === `Bearer ${token}` &&
        init.redirect === 'error',
    ),
  ).toBe(true);
  expect(transport.resolveMediaUrl('m-01')).toBe(
    'https://test.example/api/v1/media/m-01?assetTicket=media',
  );
  expect(transport.resolveMediaAssetUrl('/materials/m-01/video-source/frame?atMs=100')).toMatch(
    /&assetTicket=media$/,
  );
  expect(await transport.resolveDownloadUrl('/exports/fixture/download')).toMatch(
    /\/exports\/fixture\/download\?assetTicket=download$/,
  );
  for (const path of ['//evil.test', '/../../evil', '/%2e%2e/evil', '/\\evil', 'https://evil.test'])
    expect(() => transport.resolveApiUrl(path)).toThrow();
});

it('preserves response codes and derived rebuilding details', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        {
          error: { code: 'conflict', message: '另有更新', details: { version: 2 } },
          requestId: 'r1',
        },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({ data: null, rebuilding: { message: '正在重建', progressPercent: 15 } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const transport = new ApiTransport();
  await expect(transport.request('/fixture')).rejects.toMatchObject({
    status: 409,
    code: 'conflict',
    details: { version: 2 },
    requestId: 'r1',
  });
  await expect(transport.request('/errors')).rejects.toMatchObject({
    code: 'derived_rebuilding',
    details: { progressPercent: 15 },
  });
});

it('notifies consumers only when media URLs acquire a new ticket', async () => {
  const getTicket = (value: string) =>
    Response.json({ data: { ticket: value, expiresAt: Date.now() - 1 } });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(getTicket('first'))
      .mockResolvedValueOnce(getTicket('first'))
      .mockResolvedValueOnce(getTicket('second')),
  );
  const notify = vi.fn();
  const transport = new ApiTransport({ baseUrl: 'https://test.example', token }, notify);
  await transport.refreshMediaTicket();
  await transport.refreshMediaTicket();
  expect(notify).toHaveBeenCalledTimes(1);
  await transport.refreshMediaTicket();
  expect(notify).toHaveBeenCalledTimes(2);
  expect(transport.resolveMediaUrl('fixture')).toContain('assetTicket=second');
});

it('distinguishes transport failure, caller cancellation, timeout and non-JSON responses', async () => {
  const cancelled = new Error('cancelled');
  const caller = new AbortController();
  caller.abort(cancelled);
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(cancelled)
    .mockImplementationOnce(
      async (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason)),
        ),
    )
    .mockResolvedValueOnce(new Response('<html>missing</html>'));
  vi.stubGlobal('fetch', fetcher);
  const transport = new ApiTransport();
  await expect(transport.request('/fixture')).rejects.toMatchObject({
    code: 'unavailable',
    message: expect.stringContaining('无法连接本机'),
  });
  await expect(transport.request('/fixture', { signal: caller.signal })).rejects.toBe(cancelled);
  await expect(transport.request('/fixture', { timeoutMs: 5 })).rejects.toMatchObject({
    code: 'timeout',
  });
  await expect(transport.request('/fixture')).rejects.toMatchObject({ code: 'invalid_response' });
});

it('only accepts service origins and validates a paired connectivity handshake', async () => {
  for (const input of [
    'file:///path',
    'http://user:pass@server.test',
    'https://server.test/api',
    'https://server.test/?token=value',
    'http://',
  ])
    expect(() => normalizeServerUrl(input)).toThrow('请输入完整的服务地址');
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: { status: 'ok', schemaVersion: 6 } }))
      .mockResolvedValueOnce(Response.json({ data: { mode: 'paired', addresses: [] } })),
  );
  await expect(testConnection({ baseUrl: 'https://server.test', token })).resolves.toEqual({
    status: 'ok',
    schemaVersion: 6,
  });
});
