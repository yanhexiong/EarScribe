import { Buffer } from 'node:buffer';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { ConnectionOptions } from 'node:tls';
import { Agent } from 'undici';
import type { Dispatcher } from 'undici';
import type { SafeFetchOptions, SafeFetchResult } from './types.js';
import { SafeFetchError } from './types.js';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_REDIRECTS = 4;
const MAX_USER_AGENT_BYTES = 512;
const MAX_REFERER_BYTES = 2048;
const DOH_ENDPOINTS = [
  'https://cloudflare-dns.com/dns-query',
  'https://dns.google/resolve',
] as const;
const DOH_CACHE_TTL_MS = 30_000;
const dohAddressCache = new Map<
  string,
  { expiresAt: number; addresses: Array<{ address: string; family: number }> }
>();

function ipv4ToNumber(address: string): number | null {
  if (isIP(address) !== 4) return null;
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => part < 0 || part > 255)) return null;
  return (((octets[0]! << 24) >>> 0) + (octets[1]! << 16) + (octets[2]! << 8) + octets[3]!) >>> 0;
}

function inIpv4Range(address: number, base: string, prefix: number): boolean {
  const baseNumber = ipv4ToNumber(base);
  if (baseNumber === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (address & mask) === (baseNumber & mask);
}

function isPublicIpv4(address: string): boolean {
  const number = ipv4ToNumber(address);
  if (number === null) return false;
  const blocked: Array<[string, number]> = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ];
  return !blocked.some(([base, prefix]) => inIpv4Range(number, base, prefix));
}

function ipv6ToBigInt(address: string): bigint | null {
  if (isIP(address) !== 6) return null;
  let normalized = address.toLowerCase().split('%')[0] ?? '';
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    const ipv4 = normalized.slice(lastColon + 1);
    const number = ipv4ToNumber(ipv4);
    if (number === null) return null;
    normalized = `${normalized.slice(0, lastColon)}:${((number >>> 16) & 0xffff).toString(16)}:${(number & 0xffff).toString(16)}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  const parts =
    halves.length === 1 ? left : [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (parts.length !== 8) return null;
  return parts.reduce(
    (value, part) => (value << 16n) | BigInt(Number.parseInt(part || '0', 16)),
    0n,
  );
}

function isPublicIpv6(address: string): boolean {
  const value = ipv6ToBigInt(address);
  if (value === null) return false;
  const prefix = (base: string, bits: number): boolean => {
    const baseValue = ipv6ToBigInt(base);
    if (baseValue === null) return false;
    const mask = ((1n << BigInt(bits)) - 1n) << BigInt(128 - bits);
    return (value & mask) === (baseValue & mask);
  };
  if (prefix('::ffff:0:0', 96)) {
    const mappedIpv4 = Number(value & 0xffffffffn);
    const address4 = [24, 16, 8, 0].map((shift) => (mappedIpv4 >>> shift) & 0xff).join('.');
    return isPublicIpv4(address4);
  }
  return prefix('2000::', 3) && !prefix('2001:db8::', 32) && !prefix('2001:10::', 28);
}

function isResolverShimAddress(address: string, family: number): boolean {
  const number = family === 4 ? ipv4ToNumber(address) : null;
  return number !== null && inIpv4Range(number, '198.18.0.0', 15);
}

async function queryDnsOverHttps(
  endpoint: string,
  hostname: string,
  recordType: 'A' | 'AAAA',
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<string[]> {
  const url = new URL(endpoint);
  url.searchParams.set('name', hostname);
  url.searchParams.set('type', recordType);
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { accept: 'application/dns-json' },
      redirect: 'error',
      signal,
    });
  } catch (error) {
    throw new SafeFetchError('network', 'Public DNS verification could not reach its resolver.', {
      retryable: true,
      cause: error,
    });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new SafeFetchError('network', 'Public DNS verification returned an error.', {
      status: response.status,
      retryable: response.status >= 500,
    });
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new SafeFetchError('network', 'Public DNS resolver returned an unreadable answer.', {
      retryable: true,
      cause: error,
    });
  }
  if (typeof payload !== 'object' || payload === null || !('Status' in payload)) {
    throw new SafeFetchError('network', 'Public DNS resolver returned an invalid answer.');
  }
  const result = payload as { Status: unknown; Answer?: Array<{ type?: unknown; data?: unknown }> };
  if (result.Status !== 0 && result.Status !== 3) {
    throw new SafeFetchError('network', 'Public DNS resolver did not confirm the source hostname.');
  }
  return (result.Answer ?? [])
    .filter(
      (record) => record.type === (recordType === 'A' ? 1 : 28) && typeof record.data === 'string',
    )
    .map((record) => record.data as string);
}

async function resolvePublicAddressesOverHttps(
  hostname: string,
  timeoutMs: number,
  fetcher: typeof fetch,
): Promise<Array<{ address: string; family: number }>> {
  const cached = dohAddressCache.get(hostname);
  if (cached && cached.expiresAt > Date.now())
    return cached.addresses.map((address) => ({ ...address }));
  const signal = AbortSignal.timeout(timeoutMs);
  const queries = await Promise.all(
    DOH_ENDPOINTS.flatMap((endpoint) =>
      (['A', 'AAAA'] as const).map(async (recordType) => {
        try {
          return {
            status: 'fulfilled' as const,
            recordType,
            addresses: await queryDnsOverHttps(endpoint, hostname, recordType, signal, fetcher),
          };
        } catch (reason) {
          return { status: 'rejected' as const, reason };
        }
      }),
    ),
  );
  const successful = queries.filter(
    (query): query is Extract<(typeof queries)[number], { status: 'fulfilled' }> =>
      query.status === 'fulfilled',
  );
  if (successful.length === 0) {
    const failure = queries.find((query) => query.status === 'rejected');
    throw new SafeFetchError('network', 'Public DNS verification could not reach its resolver.', {
      retryable: true,
      cause: failure?.status === 'rejected' ? failure.reason : undefined,
    });
  }
  const addresses = [
    ...new Map(
      successful
        .flatMap((query) =>
          query.addresses.map((address) => ({
            address,
            family: query.recordType === 'A' ? 4 : 6,
          })),
        )
        .map((item) => [`${item.family}:${item.address}`, item]),
    ).values(),
  ];
  if (addresses.length === 0)
    throw new SafeFetchError('network', 'Public DNS resolvers returned no source addresses.');
  dohAddressCache.set(hostname, { expiresAt: Date.now() + DOH_CACHE_TTL_MS, addresses });
  return addresses;
}

function resolverFetcher(options: SafeFetchOptions): typeof fetch {
  const fetcher = options.dnsOverHttpsFetcher ?? fetch;
  if (!options.dispatcher) return fetcher;
  return (input, init) =>
    fetcher(input, {
      ...init,
      dispatcher: options.dispatcher,
    } as RequestInit & { dispatcher: Dispatcher });
}

function normalizeHost(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/u, '')
    .toLowerCase();
}

function hostAllowed(hostname: string, allowedHosts: readonly string[]): boolean {
  const candidate = normalizeHost(hostname);
  return allowedHosts.some((entry) => {
    const wildcard = entry.startsWith('*.');
    const allowed = normalizeHost(wildcard ? entry.slice(2) : entry);
    return candidate === allowed || (wildcard && candidate.endsWith(`.${allowed}`));
  });
}

function parseUrl(value: string, allowedPorts: readonly string[] = []): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new SafeFetchError('invalid_url', 'Source URL is invalid.', { cause: error });
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !url.hostname ||
    (url.port && url.port !== '443' && !allowedPorts.includes(url.port))
  ) {
    throw new SafeFetchError(
      'invalid_url',
      'Source URL must use HTTPS on the default port without credentials.',
    );
  }
  url.hash = '';
  return url;
}

async function verifyDestination(
  url: URL,
  options: SafeFetchOptions,
): Promise<Array<{ address: string; family: number }>> {
  if (!hostAllowed(url.hostname, options.allowedHosts)) {
    throw new SafeFetchError('disallowed_host', 'Source host is outside the allowed domain list.');
  }
  const hostname = normalizeHost(url.hostname);
  if (isIP(hostname))
    throw new SafeFetchError('private_address', 'IP literal source URLs are not accepted.');
  let addresses: Array<{ address: string; family: number }>;
  if (options.dispatcher && !options.lookupAll) {
    addresses = await resolvePublicAddressesOverHttps(
      hostname,
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      resolverFetcher(options),
    );
  } else {
    try {
      addresses = await (
        options.lookupAll ?? (async (name) => dnsLookup(name, { all: true, verbatim: true }))
      )(hostname);
    } catch (error) {
      throw new SafeFetchError('network', 'Source hostname could not be resolved.', {
        retryable: true,
        cause: error,
      });
    }
  }
  if (
    addresses.length > 0 &&
    addresses.every(({ address, family }) => isResolverShimAddress(address, family))
  ) {
    addresses = await resolvePublicAddressesOverHttps(
      hostname,
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      resolverFetcher(options),
    );
  }
  if (
    addresses.length === 0 ||
    addresses.some(
      ({ address, family }) => !(family === 4 ? isPublicIpv4(address) : isPublicIpv6(address)),
    )
  ) {
    throw new SafeFetchError(
      'private_address',
      'Source hostname resolved to a non-public network address.',
    );
  }
  return addresses;
}

function createPinnedAgent(
  address: { address: string; family: number },
  maxHeaderSize?: number,
): Agent {
  const lookup: NonNullable<ConnectionOptions['lookup']> = (_hostname, lookupOptions, callback) => {
    if (lookupOptions.all) callback(null, [{ address: address.address, family: address.family }]);
    else callback(null, address.address, address.family);
  };
  return new Agent({ connect: { lookup }, maxHeaderSize });
}

async function readBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const headerSize = response.headers.get('content-length');
  const contentLength = headerSize && /^\d+$/u.test(headerSize) ? Number(headerSize) : null;
  if (contentLength !== null && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new SafeFetchError(
      'response_too_large',
      'Source response exceeds the configured size limit.',
    );
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new SafeFetchError(
          'response_too_large',
          'Source response exceeds the configured size limit.',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function limitedHeaders(
  response: Response,
): Pick<SafeFetchResult, 'contentType' | 'contentLength' | 'etag' | 'lastModified'> {
  const contentLength = response.headers.get('content-length');
  return {
    contentType:
      response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? null,
    contentLength: contentLength && /^\d+$/u.test(contentLength) ? Number(contentLength) : null,
    etag: response.headers.get('etag'),
    lastModified: response.headers.get('last-modified'),
  };
}

function safeRequestHeaders(input?: Readonly<Record<string, string>>): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [rawName, value] of Object.entries(input ?? {})) {
    const name = rawName.toLowerCase();
    if (
      typeof value !== 'string' ||
      /[\u0000-\u001f\u007f]/u.test(value) ||
      Buffer.byteLength(value, 'utf8') === 0
    )
      continue;
    if (name === 'user-agent' && Buffer.byteLength(value, 'utf8') <= MAX_USER_AGENT_BYTES) {
      output['user-agent'] = value;
      continue;
    }
    if (name === 'referer' && Buffer.byteLength(value, 'utf8') <= MAX_REFERER_BYTES) {
      try {
        const url = parseUrl(value);
        if (!isIP(normalizeHost(url.hostname))) output.referer = url.toString();
      } catch {}
    }
  }
  return output;
}

export async function safeFetch(
  urlInput: string,
  options: SafeFetchOptions,
): Promise<SafeFetchResult> {
  if (options.allowedHosts.length === 0)
    throw new SafeFetchError('configuration', 'At least one source hostname is required.');
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetcher = options.fetcher ?? fetch;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let url = parseUrl(urlInput, options.allowedPorts);

  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const addresses = await verifyDestination(url, options);
    const ownsAgent = !options.dispatcher && !options.fetcher;
    const agent =
      options.dispatcher ??
      (options.fetcher ? null : createPinnedAgent(addresses[0]!, options.maxResponseHeaderBytes));
    let response: Response;
    try {
      const init = {
        method: 'GET',
        redirect: 'manual',
        headers: {
          accept: options.accept ?? '*/*',
          'user-agent': 'ListeningStudyMaterialImporter/1.0',
          ...safeRequestHeaders(options.headers),
        },
        signal,
        ...(agent ? { dispatcher: agent } : {}),
      } as RequestInit & { dispatcher?: Dispatcher };
      response = await fetcher(url, init);
    } catch (error) {
      if (ownsAgent) await agent?.close().catch(() => undefined);
      if (signal.aborted) {
        throw new SafeFetchError('timeout', 'Source request timed out or was cancelled.', {
          retryable: true,
          cause: error,
        });
      }
      throw new SafeFetchError('network', 'Source request failed.', {
        retryable: true,
        cause: error,
      });
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (ownsAgent) await agent?.close();
      if (!location)
        throw new SafeFetchError('http_status', 'Source returned a redirect without a location.', {
          status: response.status,
        });
      if (redirect === maxRedirects)
        throw new SafeFetchError('redirect_limit', 'Source exceeded the redirect limit.');
      url = parseUrl(new URL(location, url).toString(), options.allowedPorts);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (ownsAgent) await agent?.close();
      throw new SafeFetchError('http_status', `Source returned HTTP ${response.status}.`, {
        status: response.status,
        retryable: response.status === 408 || response.status === 429 || response.status >= 500,
      });
    }
    const headers = limitedHeaders(response);
    let bytes: Uint8Array;
    try {
      bytes = await readBody(response, maxBytes);
    } finally {
      if (ownsAgent) await agent?.close();
    }
    return { url: url.toString(), status: response.status, bytes, ...headers };
  }
  throw new SafeFetchError('redirect_limit', 'Source exceeded the redirect limit.');
}

/** Validate an HTTPS destination against the same public-address checks used by safeFetch. */
export async function assertPublicUrl(
  urlInput: string,
  options: Pick<SafeFetchOptions, 'lookupAll' | 'timeoutMs' | 'dnsOverHttpsFetcher'> & {
    allowedHosts?: readonly string[];
    allowedPorts?: readonly string[];
    dispatcher?: Dispatcher;
  } = {},
): Promise<string> {
  const url = parseUrl(urlInput, options.allowedPorts);
  await verifyDestination(url, {
    allowedHosts: options.allowedHosts ?? [url.hostname],
    lookupAll: options.lookupAll,
    timeoutMs: options.timeoutMs,
    dnsOverHttpsFetcher: options.dnsOverHttpsFetcher,
    dispatcher: options.dispatcher,
  });
  return url.toString();
}

export async function safeFetchText(
  url: string,
  options: SafeFetchOptions,
): Promise<{ text: string; response: SafeFetchResult }> {
  const response = await safeFetch(url, {
    ...options,
    accept: options.accept ?? 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
  });
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(response.bytes), response };
}
