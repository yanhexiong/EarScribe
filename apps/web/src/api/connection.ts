import type { CompanionConnectionInfo } from '@listening/contracts';
import { browserStorage, type PlatformStorage } from '../platform/storage';
import { ApiTransport, normalizeServerUrl, type TransportConnection } from './transport';

const storageKey = 'listening.server-connection';
const mediaTicketListeners = new Set<() => void>();
let mediaTicketRevision = 0;
export let defaultTransport = createTransport(readConnection(browserStorage));

function createTransport(connection?: TransportConnection) {
  const transport = new ApiTransport(connection, () => {
    if (transport !== defaultTransport) return;
    mediaTicketRevision++;
    for (const notify of mediaTicketListeners) notify();
  });
  return transport;
}

export function subscribeToMediaTickets(notify: () => void) {
  mediaTicketListeners.add(notify);
  return () => mediaTicketListeners.delete(notify);
}

export function getMediaTicketRevision() {
  return mediaTicketRevision;
}

export function readConnection(storage: PlatformStorage): TransportConnection | undefined {
  try {
    const value: unknown = JSON.parse(storage.get(storageKey) ?? 'null');
    if (!value || typeof value !== 'object') return undefined;
    const base = Reflect.get(value, 'baseUrl');
    const token = Reflect.get(value, 'token');
    if (typeof base !== 'string' || typeof token !== 'string') return undefined;
    return validateConnection({ baseUrl: base, token });
  } catch {
    return undefined;
  }
}

export function validateConnection(input: TransportConnection): TransportConnection {
  const baseUrl = normalizeServerUrl(input.baseUrl);
  const token = input.token?.trim() ?? '';
  if (!/^[!-~]{32,256}$/.test(token)) throw new Error('请输入桌面端的有效配对令牌。');
  return { baseUrl, token };
}

export function saveConnection(storage: PlatformStorage, connection: TransportConnection | null) {
  if (connection) storage.set(storageKey, JSON.stringify(validateConnection(connection)));
  else storage.remove(storageKey);
}

export async function testConnection(connection: TransportConnection, signal?: AbortSignal) {
  const transport = new ApiTransport(validateConnection(connection));
  const health = await transport.request<{ status: string; schemaVersion: number }>('/health', {
    signal,
    requireEnvelope: true,
    timeoutMs: 8_000,
  });
  if (health?.status !== 'ok' || !Number.isInteger(health.schemaVersion))
    throw new Error('该地址未返回听写间的健康状态。');
  const info = await transport.request<CompanionConnectionInfo>('/connection', {
    signal,
    requireEnvelope: true,
    timeoutMs: 8_000,
  });
  if (info?.mode !== 'paired') throw new Error('此服务尚未开启多端接入。');
  return health;
}

export function setTransportConnection(connection: TransportConnection | null) {
  defaultTransport = createTransport(connection ?? undefined);
}
