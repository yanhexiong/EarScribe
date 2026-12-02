import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { ProviderError, readLimited } from '@listening/providers';
import { readModelSettings, type Runtime } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { requestSignal } from './request-scope.js';
import { optionalApiKey } from './model-settings-schemas.js';

const timeoutMs = 15_000;
const maximumResponseBytes = 16 * 1024;
const testInputSchema = z
  .object({
    baseURL: z.string().url().max(4000).refine(isHttpURL, '服务地址必须使用 HTTP 或 HTTPS'),
    apiKey: optionalApiKey,
  })
  .partial()
  .strict();

interface ConnectivityInput {
  baseURL: string;
  apiKey: string;
  signal: AbortSignal;
  fetcher?: typeof fetch;
  timeout?: number;
  probeId?: string;
}

interface ConnectivityResult {
  ok: boolean;
  message: string;
}

export function registerDocumentParserTestRoute(route: RouteRegistrar, runtime: Runtime): void {
  route(
    'POST',
    '/settings/document-parser/test',
    async (request) => {
      const input = testInputSchema.parse(request.body ?? {});
      const parser = readModelSettings(runtime.dir).documentParser;
      const baseURL = input.baseURL ?? parser.baseURL;
      const apiKey = input.apiKey ?? parser.apiKey;
      const startedAt = performance.now();
      const result = await testMineruConnection({
        baseURL,
        apiKey,
        signal: requestSignal(request),
      });
      return {
        ...result,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      };
    },
    { processingTimeoutMs: timeoutMs + 2_000 },
  );
}

export async function testMineruConnection(input: ConnectivityInput): Promise<ConnectivityResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) return { ok: false, message: '尚未配置 MinerU API 密钥。请先填写密钥。' };

  let endpoint: string;
  try {
    endpoint = taskProbeURL(input.baseURL, input.probeId ?? `connectivity-${randomUUID()}`);
  } catch {
    return { ok: false, message: 'MinerU 服务地址无效，请检查服务地址。' };
  }

  const deadline = AbortSignal.timeout(input.timeout ?? timeoutMs);
  const signal = AbortSignal.any([input.signal, deadline]);
  let response: Response;
  try {
    response = await (input.fetcher ?? fetch)(endpoint, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal,
    });
  } catch (error) {
    if (input.signal.aborted) throw input.signal.reason ?? error;
    return transportFailure(error, deadline.aborted);
  }

  if (response.status === 401 || response.status === 403) {
    discardBody(response);
    return { ok: false, message: 'MinerU API 密钥无效或无权访问。' };
  }

  let envelope: MineruEnvelope | null;
  try {
    envelope = await readEnvelope(response, signal);
  } catch (error) {
    if (input.signal.aborted) throw input.signal.reason ?? error;
    if (deadline.aborted) return { ok: false, message: '连接 MinerU 服务超时，请检查网络后重试。' };
    discardBody(response);
    return {
      ok: false,
      message: isConnectionFailure(error)
        ? '无法连接 MinerU 服务，请检查服务地址和网络。'
        : 'MinerU 返回无法识别的响应，请检查服务地址。',
    };
  }

  if (input.signal.aborted) throw input.signal.reason;
  if (deadline.aborted) return { ok: false, message: '连接 MinerU 服务超时，请检查网络后重试。' };
  if (!envelope)
    return {
      ok: false,
      message:
        response.status === 404
          ? 'MinerU 接口不存在，请检查服务地址。'
          : 'MinerU 返回无法识别的响应，请检查服务地址。',
    };
  if (isInvalidTokenCode(envelope.code))
    return { ok: false, message: 'MinerU API 密钥无效或已过期。' };
  if (
    (response.ok || response.status === 404) &&
    (envelope.code === -60012 || envelope.code === -60013)
  )
    return { ok: true, message: '连接成功，MinerU API 密钥有效。' };
  if (response.ok && envelope.code === 0 && envelope.data)
    return { ok: true, message: '连接成功，MinerU API 密钥有效。' };
  if (response.status === 404) return { ok: false, message: 'MinerU 接口不存在，请检查服务地址。' };
  return { ok: false, message: 'MinerU 服务暂时不可用，请稍后重试。' };
}

function taskProbeURL(baseURL: string, probeId: string): string {
  const base = new URL(baseURL);
  if (!isHttpURL(base.toString())) throw new Error('Invalid service URL');
  base.pathname = `${base.pathname.replace(/\/+$/u, '')}/extract/task/${encodeURIComponent(probeId)}`;
  base.search = '';
  base.hash = '';
  return base.toString();
}

function isHttpURL(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function discardBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {});
  } catch {}
}

interface MineruEnvelope {
  code: number | string;
  data: Record<string, unknown> | null;
}

async function readEnvelope(
  response: Response,
  signal: AbortSignal,
): Promise<MineruEnvelope | null> {
  const bytes = await raceAbort(readLimited(response, maximumResponseBytes), signal);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const code = record.code;
  if (typeof code !== 'number' && typeof code !== 'string') return null;
  const data = record.data;
  return {
    code,
    data:
      data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null,
  };
}

function raceAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function isInvalidTokenCode(code: number | string): boolean {
  return code === 'A0202' || code === 'A0211';
}

function transportFailure(error: unknown, timedOut: boolean): ConnectivityResult {
  if (timedOut) return { ok: false, message: '连接 MinerU 服务超时，请检查网络后重试。' };
  return {
    ok: false,
    message: isConnectionFailure(error)
      ? '无法连接 MinerU 服务，请检查服务地址和网络。'
      : 'MinerU 连接测试失败，请检查服务地址和网络。',
  };
}

function isConnectionFailure(error: unknown): boolean {
  if (error instanceof ProviderError && error.kind === 'network') return true;
  const codes = new Set([
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EHOSTUNREACH',
  ]);
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const record = current as Record<string, unknown>;
    if (typeof record.code === 'string' && codes.has(record.code)) return true;
    current = record.cause;
  }
  return error instanceof TypeError;
}
