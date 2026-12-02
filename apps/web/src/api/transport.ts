import type { CompanionTicket, CompanionTicketInput } from '@listening/contracts';

const apiPrefix = '/api/v1';
const localUnavailable = '无法连接本机听写间服务，请确认程序仍在运行后重试。';
const remoteUnavailable = '无法连接所配置的听写间服务，请检查地址、网络和服务状态。';
const ticketPath = '/connection/asset-ticket';

export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = 'request_failed',
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}

export interface TransportConnection {
  baseUrl: string;
  token?: string;
}

interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
  requireEnvelope?: boolean;
}

export function normalizeServerUrl(value: string): string {
  const input = value.trim();
  const invalid = () => new Error('请输入完整的服务地址，例如 https://listening.example.net。');
  if (!/^https?:\/\//i.test(input) || /[\\\s]/.test(input)) throw invalid();
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalid();
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw invalid();
  return url.origin;
}

function apiPath(path: string) {
  if (
    !/^\/(?!\/)/.test(path) ||
    path.includes('\\') ||
    path.includes('#') ||
    /(?:^|\/)(?:\.|%2e){1,2}(?=\/|\?|$)/i.test(path.split('?')[0])
  )
    throw new Error('无效的服务接口路径。');
  return apiPrefix + path;
}

function timeoutFor(init: ApiRequestOptions) {
  if (init.timeoutMs !== undefined) return init.timeoutMs;
  if (init.body instanceof FormData) return 11 * 60_000;
  return !init.method || ['GET', 'HEAD'].includes(init.method.toUpperCase()) ? 15_000 : 120_000;
}

function withTicket(url: string, ticket: string) {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}assetTicket=${encodeURIComponent(ticket)}`;
}

export class ApiTransport {
  readonly baseUrl: string;
  private readonly token: string;
  private media: CompanionTicket | undefined;
  private refreshing: Promise<void> | undefined;

  constructor(
    connection: TransportConnection = { baseUrl: '' },
    private readonly onMediaTicketChange?: () => void,
  ) {
    this.baseUrl = connection.baseUrl ? normalizeServerUrl(connection.baseUrl) : '';
    this.token = connection.token?.trim() ?? '';
  }

  resolveApiUrl(path: string): string {
    return this.baseUrl + apiPath(path);
  }

  resolveMediaUrl(id: string): string {
    return this.resolveMediaAssetUrl(`/media/${encodeURIComponent(id)}`);
  }

  resolveMediaAssetUrl(path: string): string {
    const url = this.resolveApiUrl(path);
    return this.media ? withTicket(url, this.media.ticket) : url;
  }

  async resolveDownloadUrl(path: string): Promise<string> {
    const url = this.resolveApiUrl(path);
    if (!this.token) return url;
    const ticket = await this.issueTicket({ kind: 'download', path });
    return withTicket(url, ticket.ticket);
  }

  async refreshMediaTicket(): Promise<void> {
    if (!this.token || (this.media && this.media.expiresAt > Date.now() + 10 * 60_000)) return;
    if (!this.refreshing) {
      this.refreshing = this.issueTicket({ kind: 'media', previousTicket: this.media?.ticket })
        .then((ticket) => {
          const changed = this.media?.ticket !== ticket.ticket;
          this.media = ticket;
          if (changed) this.onMediaTicketChange?.();
        })
        .finally(() => {
          this.refreshing = undefined;
        });
    }
    return this.refreshing;
  }

  async request<T>(path: string, init: ApiRequestOptions = {}): Promise<T> {
    const data = await this.send<T>(path, init);
    // A successful data request prepares URLs before media is rendered. A lost connection does
    // not discard the response that already arrived. Foreground renewal keeps each URL stable.
    if (path !== '/connection' && path !== '/health')
      await this.refreshMediaTicket().catch(() => undefined);
    return data;
  }

  requestAudio(path: string, init: ApiRequestOptions): Promise<Blob> {
    return this.send(path, init, async (response) => {
      const audio = await response.blob();
      if (!audio.size || !/^audio\/(?:wav|mpeg)(?:;|$)/iu.test(audio.type))
        throw new ApiFailure(
          '语音合成服务返回的音频无法读取。',
          response.status,
          'invalid_response',
        );
      return audio;
    });
  }

  private issueTicket(input: CompanionTicketInput): Promise<CompanionTicket> {
    return this.send(ticketPath, { method: 'POST', body: JSON.stringify(input), timeoutMs: 8_000 });
  }

  private async send<T>(
    path: string,
    options: ApiRequestOptions,
    readSuccess?: (response: Response) => Promise<T>,
  ): Promise<T> {
    const { signal: caller, requireEnvelope, timeoutMs: _timeout, ...init } = options;
    const headers = new Headers(init.headers);
    if (typeof init.body === 'string' && !headers.has('Content-Type'))
      headers.set('Content-Type', 'application/json');
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    const deadline = AbortSignal.timeout(timeoutFor(options));
    const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
    let response: Response;
    let payload: unknown;
    try {
      response = await fetch(this.resolveApiUrl(path), {
        ...init,
        headers,
        signal,
        credentials: this.baseUrl ? 'omit' : 'same-origin',
        redirect: this.token ? 'error' : init.redirect,
      });
      if (response.ok && readSuccess) {
        const result = await readSuccess(response);
        signal.throwIfAborted();
        return result;
      }
      payload = await response.json().catch(() => null);
      signal.throwIfAborted();
    } catch (reason) {
      if (caller?.aborted) throw caller.reason;
      if (deadline.aborted) throw new ApiFailure('服务响应超时，请稍后重试。', 0, 'timeout');
      if (reason instanceof TypeError)
        throw new ApiFailure(this.baseUrl ? remoteUnavailable : localUnavailable, 0, 'unavailable');
      throw reason;
    }
    return unwrapResponse<T>(response, payload, requireEnvelope);
  }
}

function unwrapResponse<T>(response: Response, payload: unknown, requireEnvelope?: boolean): T {
  const body = payload as {
    data?: T;
    error?: { code?: string; message?: string; details?: unknown };
    rebuilding?: { message: string };
    requestId?: string;
  } | null;
  if (!response.ok) {
    throw new ApiFailure(
      body?.error?.message || `请求失败（${response.status}）`,
      response.status,
      body?.error?.code,
      body?.requestId,
      body?.error?.details,
    );
  }
  if (body?.rebuilding)
    throw new ApiFailure(
      body.rebuilding.message,
      response.status,
      'derived_rebuilding',
      body.requestId,
      body.rebuilding,
    );
  if (body && typeof body === 'object' && 'data' in body) return body.data as T;
  if (requireEnvelope || payload === null)
    throw new ApiFailure('服务响应格式不正确。', response.status, 'invalid_response');
  return payload as T;
}
