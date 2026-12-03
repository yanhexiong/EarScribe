import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetch as undiciFetch, ProxyAgent, Socks5ProxyAgent } from 'undici';
import type {
  Dispatcher,
  ProxyAgent as ProxyAgentType,
  Socks5ProxyAgent as Socks5ProxyAgentType,
} from 'undici';
import { z } from 'zod';
import type {
  NetworkProxyTestResult,
  PublicNetworkProxyConfig,
  UpdateNetworkProxyConfig,
} from '@listening/contracts';
import { DomainError } from '@listening/domain';

export const NETWORK_PROXY_TEST_URL = 'https://www.youtube.com/generate_204';

export interface NetworkProxySettings {
  version: number;
  enabled: boolean;
  bypassDomestic?: boolean;
  url: string;
  username: string;
  password: string;
  status: PublicNetworkProxyConfig['status'];
  testedAt: string | null;
  diagnostic: string | null;
}

const defaultConfig: NetworkProxySettings = {
  version: 1,
  enabled: false,
  url: '',
  username: '',
  password: '',
  status: 'disabled',
  testedAt: null,
  diagnostic: null,
};

const configSchema = z
  .object({
    version: z.number().int().positive(),
    enabled: z.boolean(),
    bypassDomestic: z.boolean().optional(),
    url: z.string().max(2048),
    username: z.string().max(255),
    password: z.string().max(2000),
    status: z.enum(['disabled', 'not_tested', 'success', 'failed']),
    testedAt: z.string().datetime().nullable(),
    diagnostic: z.string().max(500).nullable(),
  })
  .strict();

const updateSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    enabled: z.boolean(),
    bypassDomestic: z.boolean().optional(),
    url: z.string().max(2048),
    username: z.string().max(255).optional(),
    password: z.string().max(2000).optional(),
    clearCredentials: z.boolean().optional(),
  })
  .strict();

const ambientProxyEnvironmentKeys = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'FTP_PROXY',
  'ftp_proxy',
] as const;

export class NetworkProxyConfigError extends DomainError {
  constructor(message: string) {
    super('validation_error', message);
    this.name = 'NetworkProxyConfigError';
  }
}

export class NetworkProxyConflictError extends DomainError {
  constructor() {
    super('conflict', '网络代理设置已被其他请求修改，请刷新后重试。');
    this.name = 'NetworkProxyConflictError';
  }
}

export type NetworkProxyDispatcher = Dispatcher & {
  close(): Promise<void>;
};

export function readNetworkProxyConfig(dataDir: string): PublicNetworkProxyConfig {
  const stored = readStoredConfig(dataDir);
  return {
    version: stored.version,
    enabled: stored.enabled,
    bypassDomestic: stored.bypassDomestic ?? true,
    url: stored.url,
    username: stored.username,
    password: '',
    authConfigured: Boolean(stored.username || stored.password),
    status: stored.enabled ? stored.status : 'disabled',
    testedAt: stored.testedAt,
    diagnostic: stored.diagnostic,
  };
}

/** Runtime-only settings including credentials; never return this value from an HTTP route. */
export function readNetworkProxySettings(dataDir: string): NetworkProxySettings {
  return readStoredConfig(dataDir);
}

export function updateNetworkProxyConfig(
  dataDir: string,
  input: UpdateNetworkProxyConfig,
): PublicNetworkProxyConfig {
  const update = updateSchema.parse(input);
  const current = readStoredConfig(dataDir);
  if (update.expectedVersion !== current.version) throw new NetworkProxyConflictError();
  if (update.clearCredentials && (update.username !== undefined || update.password !== undefined))
    throw new NetworkProxyConfigError('清除代理认证时不能同时提交用户名或密码。');

  const url = normalizeProxyUrl(update.url, update.enabled);
  const username = update.clearCredentials
    ? ''
    : nonEmptyOrExisting(update.username, current.username);
  const password = update.clearCredentials
    ? ''
    : nonEmptyOrExisting(update.password, current.password);
  const changed =
    current.enabled !== update.enabled ||
    current.url !== url ||
    current.username !== username ||
    current.password !== password;
  const next: NetworkProxySettings = {
    version: current.version + 1,
    enabled: update.enabled,
    bypassDomestic: update.bypassDomestic ?? current.bypassDomestic ?? true,
    url,
    username,
    password,
    status: changed ? (update.enabled ? 'not_tested' : 'disabled') : current.status,
    testedAt: changed ? null : current.testedAt,
    diagnostic: changed ? null : current.diagnostic,
  };
  writeStoredConfig(dataDir, next);
  return readNetworkProxyConfig(dataDir);
}

export function recordNetworkProxyTest(
  dataDir: string,
  result: NetworkProxyTestResult,
  expectedVersion?: number,
): PublicNetworkProxyConfig {
  const current = readStoredConfig(dataDir);
  if (expectedVersion !== undefined && current.version !== expectedVersion)
    return readNetworkProxyConfig(dataDir);
  const next: NetworkProxySettings = {
    ...current,
    status: result.status,
    testedAt: result.testedAt,
    diagnostic: result.diagnostic,
  };
  writeStoredConfig(dataDir, next);
  return readNetworkProxyConfig(dataDir);
}

/** The returned dispatcher is scoped to one import request and must be closed by its caller. */
export function createNetworkProxyDispatcher(
  config: Pick<NetworkProxySettings, 'enabled' | 'url' | 'username' | 'password'>,
  options: { connectTimeoutMs?: number } = {},
): NetworkProxyDispatcher | null {
  if (!config.enabled) return null;
  const url = new URL(normalizeProxyUrl(config.url, true));
  const username = config.username || undefined;
  const password = config.password || undefined;
  const connectTimeout = options.connectTimeoutMs ?? 5000;
  if (url.protocol === 'socks5:' || url.protocol === 'socks5h:') {
    url.protocol = 'socks5:';
    return new Socks5ProxyAgent(url, {
      ...(username !== undefined ? { username } : {}),
      ...(password !== undefined ? { password } : {}),
      connectTimeout,
    }) as Socks5ProxyAgentType & NetworkProxyDispatcher;
  }
  if (username || password) {
    const authorization = Buffer.from(`${username ?? ''}:${password ?? ''}`).toString('base64');
    return new ProxyAgent({
      uri: url.toString(),
      token: `Basic ${authorization}`,
      proxyTunnel: false,
      connectTimeout,
    }) as ProxyAgentType & NetworkProxyDispatcher;
  }
  return new ProxyAgent({
    uri: url.toString(),
    proxyTunnel: false,
    connectTimeout,
  }) as ProxyAgentType & NetworkProxyDispatcher;
}

const domesticDownloadHosts = [
  'registry.npmmirror.com',
  'cdn.npmmirror.com',
  'hf-mirror.com',
  'pypi.tuna.tsinghua.edu.cn',
  'mirrors.aliyun.com',
  'mirrors.huaweicloud.com',
];
const overseasDownloadDomains = [
  'gyan.dev',
  'huggingface.co',
  'hf.co',
  'pypi.org',
  'pythonhosted.org',
  'github.com',
  'githubusercontent.com',
  'npmjs.org',
];
const loopbackHosts = ['localhost', '127.0.0.1', '[::1]'];
type ProxyCredentials = Pick<NetworkProxySettings, 'enabled' | 'url' | 'username' | 'password'>;

export function parseWinInetProxyList(value: string): Partial<Record<'http' | 'https', string>> {
  const result: Partial<Record<'http' | 'https', string>> = {};
  for (const entry of value.trim().split(';')) {
    const match = /^(http|https)=(.+)$/i.exec(entry.trim());
    if (match) {
      const protocol = match[1].toLowerCase() as 'http' | 'https';
      result[protocol] = match[2].trim();
    } else if (entry.trim() && !entry.includes('=')) {
      result.http ??= entry.trim();
      result.https ??= entry.trim();
    }
  }
  return result;
}

let winInetCache:
  { expires: number; value: Promise<ReturnType<typeof parseWinInetProxyList>> } | undefined;
function winInetProxy(): Promise<ReturnType<typeof parseWinInetProxyList>> {
  if (process.platform !== 'win32') return Promise.resolve({});
  if (!winInetCache || winInetCache.expires < Date.now()) {
    const value = new Promise<ReturnType<typeof parseWinInetProxyList>>((resolve) => {
      execFile(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'),
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { timeout: 3000, windowsHide: true },
        (error, stdout) => {
          const enabled = /^\s*ProxyEnable\s+REG_DWORD\s+0x1\s*$/im.test(stdout);
          const server = /^\s*ProxyServer\s+REG_SZ\s+([^\r\n]+)/im.exec(stdout)?.[1];
          resolve(!error && enabled && server ? parseWinInetProxyList(server) : {});
        },
      );
    });
    winInetCache = { expires: Date.now() + 15_000, value };
  }
  return winInetCache.value;
}

function systemProxyCredentials(value: string | undefined): ProxyCredentials | null {
  if (!value) return null;
  try {
    const proxy = new URL(value.includes('://') ? value : 'http://' + value);
    const username = decodeURIComponent(proxy.username);
    const password = decodeURIComponent(proxy.password);
    proxy.username = '';
    proxy.password = '';
    return { enabled: true, url: normalizeProxyUrl(proxy.href, true), username, password };
  } catch {
    return null;
  }
}

function noProxy(target: URL, env: NodeJS.ProcessEnv) {
  return (env.NO_PROXY ?? env.no_proxy ?? '').split(',').some((value) => {
    const token = value
      .trim()
      .toLowerCase()
      .replace(/^\*?\./, '');
    const port = target.port || (target.protocol === 'https:' ? '443' : '80');
    return (
      token === '*' ||
      target.hostname === token ||
      target.host === token ||
      target.hostname.endsWith('.' + token) ||
      (target.hostname + ':' + port).endsWith('.' + token)
    );
  });
}

type DownloadRoute = { kind: 'direct' } | { kind: 'app' | 'system'; proxy: ProxyCredentials };
const directRoute: DownloadRoute = { kind: 'direct' };

async function downloadRoutes(
  target: URL,
  config: NetworkProxySettings,
  env: NodeJS.ProcessEnv,
  system: typeof winInetProxy,
): Promise<DownloadRoute[]> {
  if (loopbackHosts.includes(target.hostname)) return [directRoute];
  const domestic = domesticDownloadHosts.includes(target.hostname);
  if (config.enabled) {
    const app: DownloadRoute = { kind: 'app', proxy: config };
    return domestic && config.bypassDomestic !== false ? [directRoute, app] : [app];
  }
  if (
    !domestic &&
    !overseasDownloadDomains.some(
      (domain) => target.hostname === domain || target.hostname.endsWith('.' + domain),
    )
  )
    return [directRoute];
  if (noProxy(target, env)) return [directRoute];
  const protocol = target.protocol === 'https:' ? 'https' : 'http';
  const ambient =
    protocol === 'https'
      ? env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy
      : env.HTTP_PROXY || env.http_proxy;
  const proxy =
    systemProxyCredentials(ambient) ?? systemProxyCredentials((await system())[protocol]);
  if (!proxy) return [directRoute];
  const fallback: DownloadRoute = { kind: 'system', proxy };
  return domestic && config.bypassDomestic !== false
    ? [directRoute, fallback]
    : [fallback, directRoute];
}

/** Download-only routing. Re-evaluate each redirect so a mirror can redirect to an overseas CDN. */
export function createDownloadFetch(
  config: NetworkProxySettings,
  options: {
    env?: NodeJS.ProcessEnv;
    systemProxy?: typeof winInetProxy;
    validateHop?: (url: URL, hop: number) => void | Promise<void>;
    request?: (url: URL, init: RequestInit & { dispatcher?: Dispatcher }) => Promise<Response>;
  } = {},
) {
  const dispatchers = new Map<string, NetworkProxyDispatcher>();
  const request = options.request ?? ((url, init) => fetch(url, init));
  const download: typeof fetch = async (input, init = {}) => {
    let url = new URL(typeof input === 'object' && 'url' in input ? input.url : input);
    let headers = new Headers(
      init.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const signal = init.signal ?? (input instanceof Request ? input.signal : undefined);
    for (let hop = 0; hop <= 8; hop++) {
      await options.validateHop?.(url, hop);
      if (
        url.username ||
        url.password ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && loopbackHosts.includes(url.hostname)))
      )
        throw new Error('Download URL or redirect must use HTTPS.');
      const routes = await downloadRoutes(
        url,
        config,
        options.env ?? process.env,
        options.systemProxy ?? winInetProxy,
      );
      let response: Response | undefined;
      for (const [index, route] of routes.entries()) {
        const retry = index + 1 < routes.length;
        const connect = new AbortController();
        const timer = setTimeout(
          () => connect.abort(new Error('Download connection timed out.')),
          12_000,
        );
        try {
          let dispatcher: NetworkProxyDispatcher | undefined;
          if (route.kind !== 'direct') {
            dispatcher = dispatchers.get(route.proxy.url);
            if (!dispatcher) {
              dispatcher = createNetworkProxyDispatcher(route.proxy)!;
              dispatchers.set(route.proxy.url, dispatcher);
            }
          }
          response = await request(url, {
            ...init,
            headers,
            redirect: 'manual',
            signal: signal ? AbortSignal.any([signal, connect.signal]) : connect.signal,
            ...(dispatcher ? { dispatcher } : {}),
          });
          if (!retry || ![403, 407, 408, 425, 429, 500, 502, 503, 504].includes(response.status))
            break;
          await response.body?.cancel();
          response = undefined;
        } catch (error) {
          signal?.throwIfAborted();
          if (!retry) throw error;
        } finally {
          clearTimeout(timer);
        }
      }
      if (!response) throw new Error('Download connection failed.');
      const location = response.headers.get('location');
      if (
        !location ||
        ![301, 302, 303, 307, 308].includes(response.status) ||
        init.redirect === 'manual'
      )
        return response;
      await response.body?.cancel();
      if (init.redirect === 'error') throw new Error('Download redirect was refused.');
      const next = new URL(location, url);
      if (url.origin !== next.origin) {
        headers = new Headers(headers);
        headers.delete('authorization');
        headers.delete('cookie');
      }
      if (url.protocol === 'https:' && next.protocol !== 'https:')
        throw new Error('Download redirect downgraded HTTPS.');
      url = next;
    }
    throw new Error('Too many download redirects.');
  };
  return {
    fetch: download,
    close: async () => {
      await Promise.allSettled([...dispatchers.values()].map((dispatcher) => dispatcher.close()));
    },
  };
}

/** Ordered per-command proxy environments for installers that run outside Node. */
export async function downloadProxyEnvironments(dataDir: string, url: string, env = process.env) {
  const routes = await downloadRoutes(new URL(url), readStoredConfig(dataDir), env, winInetProxy);
  return routes.map((route) => proxyEnvironment(route.kind === 'direct' ? null : route.proxy, env));
}

/** Clears inherited proxy variables so downloads use only the explicitly saved proxy setting. */
export function ytDlpEnvironment(
  dataDir: string,
  baseEnvironment: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return proxyEnvironment(readStoredConfig(dataDir), baseEnvironment);
}

function proxyEnvironment(stored: ProxyCredentials | null, baseEnvironment: NodeJS.ProcessEnv) {
  const result = { ...baseEnvironment };
  for (const key of ambientProxyEnvironmentKeys) delete result[key];
  if (!stored?.enabled) return result;

  const proxyUrl = new URL(stored.url);
  if (stored.username || stored.password) {
    proxyUrl.username = stored.username;
    proxyUrl.password = stored.password;
  }
  const proxy = proxyUrl.toString();
  result.HTTP_PROXY = proxy;
  result.HTTPS_PROXY = proxy;
  result.ALL_PROXY = proxy;
  result.http_proxy = proxy;
  result.https_proxy = proxy;
  result.all_proxy = proxy;
  result.NO_PROXY = '';
  result.no_proxy = '';
  return result;
}

export function redactProxyUserInfo(value: string): string {
  return value.replace(/(\b[a-z][a-z\d+.-]*:\/\/)[^/\s@]+@/giu, '$1[redacted]@');
}

/** A fixed YouTube HTTPS probe; it verifies proxy reachability, not media or caption availability. */
export async function testNetworkProxy(
  dataDir: string,
  options: { targetUrl?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<NetworkProxyTestResult> {
  const testedAt = new Date().toISOString();
  const stored = readStoredConfig(dataDir);
  if (!stored.enabled)
    return { status: 'disabled', testedAt, diagnostic: '代理已关闭，未进行连接测试。' };

  const dispatcher = createNetworkProxyDispatcher(stored, {
    connectTimeoutMs: options.timeoutMs ?? 8000,
  });
  try {
    const response = await undiciFetch(options.targetUrl ?? NETWORK_PROXY_TEST_URL, {
      method: 'GET',
      redirect: 'error',
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 8000)])
        : AbortSignal.timeout(options.timeoutMs ?? 8000),
      dispatcher: dispatcher!,
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 200 && response.status < 300) {
      return {
        status: 'success',
        testedAt,
        diagnostic: `代理已连接，YouTube HTTPS 探测返回 HTTP ${response.status}。这不代表具体视频可下载。`,
      };
    }
    return {
      status: 'failed',
      testedAt,
      diagnostic: `代理已连通，但 YouTube HTTPS 探测返回 HTTP ${response.status}。`,
    };
  } catch {
    options.signal?.throwIfAborted();
    return {
      status: 'failed',
      testedAt,
      diagnostic: '代理连接失败，请检查代理地址、认证信息和网络。',
    };
  } finally {
    await dispatcher?.close().catch(() => undefined);
  }
}

function nonEmptyOrExisting(value: string | undefined, existing: string): string {
  return value === undefined || value === '' ? existing : value;
}

function normalizeProxyUrl(value: string, enabled: boolean): string {
  const input = value.trim();
  if (!input && !enabled) return '';
  if (!input) throw new NetworkProxyConfigError('启用代理前请填写代理地址。');
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new NetworkProxyConfigError('代理地址必须是有效的 HTTP、HTTPS 或 SOCKS5 地址。');
  }
  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol))
    throw new NetworkProxyConfigError('代理协议仅支持 HTTP、HTTPS、SOCKS5 和 SOCKS5H。');
  if (!url.hostname || url.username || url.password || url.search || url.hash)
    throw new NetworkProxyConfigError('代理地址不得包含账号、密码、查询参数或片段。');
  if (url.pathname !== '/' && url.pathname !== '')
    throw new NetworkProxyConfigError('代理地址只能包含协议、主机和端口。');
  if (url.port === '0') throw new NetworkProxyConfigError('代理端口必须在 1 到 65535 之间。');
  url.pathname = '';
  return url.toString().replace(/\/$/u, '');
}

function readStoredConfig(dataDir: string): NetworkProxySettings {
  const filename = join(dataDir, 'network.json');
  if (!existsSync(filename)) return { ...defaultConfig };
  const source = readFileSync(filename, 'utf8');
  let input: unknown;
  try {
    input = JSON.parse(source);
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new Error('网络代理配置文件不是有效 JSON。', { cause: error });
    throw error;
  }
  const parsed = configSchema.safeParse(input);
  if (!parsed.success) throw new Error('网络代理配置文件格式无效。');
  const config = parsed.data;
  try {
    config.url = normalizeProxyUrl(config.url, config.enabled);
  } catch (error) {
    if (error instanceof NetworkProxyConfigError)
      throw new Error('网络代理配置文件中的代理地址无效。', { cause: error });
    throw error;
  }
  return config;
}

function writeStoredConfig(dataDir: string, config: NetworkProxySettings): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const destination = join(dataDir, 'network.json');
  const temporary = join(dataDir, `.network.${randomUUID()}.tmp`);
  writeFileSync(temporary, JSON.stringify(config, null, 2), { flag: 'wx', mode: 0o600 });
  renameSync(temporary, destination);
}
