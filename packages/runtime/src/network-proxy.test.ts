import type { AddressInfo } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetch as undiciFetch } from 'undici';
import {
  createNetworkProxyDispatcher,
  createDownloadFetch,
  parseWinInetProxyList,
  recordNetworkProxyTest,
  readNetworkProxyConfig,
  readNetworkProxySettings,
  testNetworkProxy,
  updateNetworkProxyConfig,
  ytDlpEnvironment,
} from './network-proxy.js';

const directories: string[] = [];
const closers: Array<() => Promise<void>> = [];

it('routes China mirrors directly, with app proxy fallback, and respects the bypass setting', async () => {
  const dir = await makeDirectory();
  const base = { ...readNetworkProxySettings(dir), enabled: true, url: 'http://127.0.0.1:8080' };
  const calls: boolean[] = [];
  const request = vi.fn(async (_url: URL, init: { dispatcher?: unknown }) => {
    calls.push(Boolean(init.dispatcher));
    return new Response('', { status: init.dispatcher ? 200 : 503 });
  });
  const directFirst = createDownloadFetch(base, { request, env: {} });
  await directFirst.fetch('https://registry.npmmirror.com/test');
  await directFirst.fetch('https://www.gyan.dev/test');
  await directFirst.close();
  const proxyFirst = createDownloadFetch({ ...base, bypassDomestic: false }, { request, env: {} });
  await proxyFirst.fetch('https://hf-mirror.com/test');
  await proxyFirst.close();
  expect(calls).toEqual([false, true, true, true]);
});

it('uses WinINET or HTTPS_PROXY for overseas downloads and retries a dead system proxy directly', async () => {
  const dir = await makeDirectory();
  const calls: string[] = [];
  const request = vi.fn(async (url: URL, init: { dispatcher?: unknown }) => {
    calls.push(url.hostname + (init.dispatcher ? ':proxy' : ':direct'));
    if (init.dispatcher) throw new Error('connection refused');
    if (url.hostname === 'huggingface.co')
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://cdn.npmmirror.com/test' },
      });
    return new Response('downloaded');
  });
  const systemProxy = vi.fn(async () =>
    parseWinInetProxyList('http=127.0.0.1:8371;https=127.0.0.1:8372'),
  );
  const download = createDownloadFetch(readNetworkProxySettings(dir), {
    request,
    systemProxy,
    env: {},
  });
  expect(await (await download.fetch('https://huggingface.co/model')).text()).toBe('downloaded');
  await download.close();
  const fromEnv = createDownloadFetch(readNetworkProxySettings(dir), {
    request,
    systemProxy,
    env: { HTTPS_PROXY: 'http://127.0.0.1:8373' },
  });
  await fromEnv.fetch('https://files.pythonhosted.org/file.whl');
  await fromEnv.close();
  expect(calls).toEqual([
    'huggingface.co:proxy',
    'huggingface.co:direct',
    'cdn.npmmirror.com:direct',
    'files.pythonhosted.org:proxy',
    'files.pythonhosted.org:direct',
  ]);
});

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'listening-proxy-'));
  directories.push(directory);
  return directory;
}

async function listen(server: ReturnType<typeof createHttpServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  closers.push(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  return address.port;
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('network proxy configuration', () => {
  it('stores an explicit proxy outside API backups and never returns its password', async () => {
    const dir = await makeDirectory();
    expect(readNetworkProxyConfig(dir)).toMatchObject({
      version: 1,
      enabled: false,
      url: '',
      password: '',
      authConfigured: false,
      status: 'disabled',
    });

    const configured = updateNetworkProxyConfig(dir, {
      expectedVersion: 1,
      enabled: true,
      url: 'http://localhost:8080/',
      username: 'proxy-user',
      password: 'private-secret',
    });
    expect(configured).toMatchObject({
      version: 2,
      enabled: true,
      url: 'http://localhost:8080',
      username: 'proxy-user',
      password: '',
      authConfigured: true,
      status: 'not_tested',
    });
    expect(await readFile(join(dir, 'network.json'), 'utf8')).toContain('private-secret');
    if (process.platform !== 'win32')
      expect((await stat(join(dir, 'network.json'))).mode & 0o777).toBe(0o600);

    const unchangedSecret = updateNetworkProxyConfig(dir, {
      expectedVersion: 2,
      enabled: true,
      url: 'http://localhost:8080',
      username: '',
      password: '',
    });
    expect(unchangedSecret.authConfigured).toBe(true);
    expect(readNetworkProxySettings(dir).password).toBe('private-secret');

    const cleared = updateNetworkProxyConfig(dir, {
      expectedVersion: 3,
      enabled: true,
      url: 'http://localhost:8080',
      clearCredentials: true,
    });
    expect(cleared.authConfigured).toBe(false);
    expect(readNetworkProxySettings(dir).password).toBe('');
  });

  it.each([
    ['unsupported scheme', 'ftp://proxy.local:21'],
    ['userinfo in endpoint', 'http://user:pass@proxy.local:8080'],
    ['query string', 'http://proxy.local:8080/?token=secret'],
    ['path', 'http://proxy.local:8080/proxy'],
    ['zero port', 'http://proxy.local:0'],
  ])('rejects %s without changing the saved version', async (_label, url) => {
    const dir = await makeDirectory();
    expect(() =>
      updateNetworkProxyConfig(dir, {
        expectedVersion: 1,
        enabled: true,
        url,
      }),
    ).toThrow();
    expect(readNetworkProxyConfig(dir).version).toBe(1);
  });

  it('removes ambient proxy variables when disabled and uses only the saved endpoint when enabled', async () => {
    const dir = await makeDirectory();
    const inherited = {
      HTTP_PROXY: 'http://ambient.invalid:8123',
      HTTPS_PROXY: 'http://ambient.invalid:8123',
      ALL_PROXY: 'socks5://ambient.invalid:1080',
      NO_PROXY: 'youtube.com',
      PATH: '/bin',
    };
    expect(ytDlpEnvironment(dir, inherited)).toEqual({ PATH: '/bin' });

    updateNetworkProxyConfig(dir, {
      expectedVersion: 1,
      enabled: true,
      url: 'socks5h://127.0.0.1:1080',
      username: 'proxy user',
      password: 'p@ss word',
    });
    const env = ytDlpEnvironment(dir, inherited);
    expect(env.HTTP_PROXY).toBe('socks5h://proxy%20user:p%40ss%20word@127.0.0.1:1080');
    expect(env.HTTPS_PROXY).toBe(env.HTTP_PROXY);
    expect(env.NO_PROXY).toBe('');
    expect(env.ALL_PROXY).toBe(env.HTTP_PROXY);
  });

  it('sends HTTP requests through the configured authenticated local proxy', async () => {
    const dir = await makeDirectory();
    let proxyRequest: { url?: string; authorization?: string; host?: string } = {};
    const proxy = createHttpServer((request, response) => {
      proxyRequest = {
        url: request.url,
        authorization: request.headers['proxy-authorization'],
        host: request.headers.host,
      };
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('served by proxy');
    });
    const port = await listen(proxy);
    updateNetworkProxyConfig(dir, {
      expectedVersion: 1,
      enabled: true,
      url: `http://127.0.0.1:${port}`,
      username: 'proxy-user',
      password: 'proxy-password',
    });
    const dispatcher = createNetworkProxyDispatcher(readNetworkProxySettings(dir));
    try {
      const response = await undiciFetch('http://target.example.invalid/video', {
        dispatcher: dispatcher!,
        signal: AbortSignal.timeout(5000),
      });
      expect(await response.text()).toBe('served by proxy');
      expect(proxyRequest.url).toBe('http://target.example.invalid/video');
      expect(proxyRequest.host).toBe('target.example.invalid');
      expect(proxyRequest.authorization).toBe(
        `Basic ${Buffer.from('proxy-user:proxy-password').toString('base64')}`,
      );
    } finally {
      await dispatcher?.close();
    }
  });

  it('tests through a configured proxy, persists only a sanitized result, and times out cleanly', async () => {
    const dir = await makeDirectory();
    let observedUrl: string | undefined;
    const proxy = createHttpServer((request) => {
      observedUrl = request.url;
    });
    const port = await listen(proxy);
    updateNetworkProxyConfig(dir, {
      expectedVersion: 1,
      enabled: true,
      url: `http://127.0.0.1:${port}`,
      username: 'hidden-user',
      password: 'hidden-password',
    });

    const result = await testNetworkProxy(dir, {
      targetUrl: 'http://youtube.test/generate_204',
      timeoutMs: 500,
    });
    expect(result.status).toBe('failed');
    expect(result.diagnostic).not.toContain('hidden-password');
    expect(observedUrl).toBe('http://youtube.test/generate_204');
  });

  it('constructs Undici SOCKS5 agents for SOCKS5 and SOCKS5H without parsing credentials from URLs', async () => {
    const dir = await makeDirectory();
    updateNetworkProxyConfig(dir, {
      expectedVersion: 1,
      enabled: true,
      url: 'socks5h://127.0.0.1:1080',
      username: 'user',
      password: 'secret',
    });
    const dispatcher = createNetworkProxyDispatcher(readNetworkProxySettings(dir));
    expect(dispatcher).toBeTruthy();
    await dispatcher?.close();
  });

  it('does not store an old proxy test result over a newer configuration', async () => {
    const dir = await makeDirectory();
    updateNetworkProxyConfig(dir, {
      expectedVersion: 1,
      enabled: true,
      url: 'http://127.0.0.1:8080',
    });
    updateNetworkProxyConfig(dir, {
      expectedVersion: 2,
      enabled: false,
      url: '',
    });
    recordNetworkProxyTest(
      dir,
      {
        status: 'success',
        testedAt: new Date().toISOString(),
        diagnostic: 'stale result',
      },
      2,
    );
    expect(readNetworkProxyConfig(dir)).toMatchObject({
      version: 3,
      enabled: false,
      status: 'disabled',
      diagnostic: null,
    });
  });
});
