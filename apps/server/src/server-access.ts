import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AssetTickets } from './companion-tickets.js';

const loopback = new Set(['localhost', '127.0.0.1', '::1']);
const wildcard = new Set(['0.0.0.0', '::']);
const shellOrigins = ['https://localhost', 'capacitor://localhost', 'tauri://localhost'];
const devOrigins = ['http://127.0.0.1:5173', 'http://localhost:5173'];
const corsMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const corsHeaders = ['authorization', 'content-type', 'range'];

export interface ServerAccessConfiguration {
  host: string;
  tokenDigest: Buffer | null;
  allowedOrigins: ReadonlySet<string>;
  allowedHosts: ReadonlySet<string>;
}

function list(value?: string): string[] {
  return (
    value
      ?.split(',')
      .map((part) => part.trim())
      .filter(Boolean) ?? []
  );
}

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

function parseAuthority(value: string) {
  if (!/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/i.test(value)) return null;
  try {
    const url = new URL(`http://${value}`);
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(hostname) === 4 && value.split(':')[0] !== hostname) return null;
    return { authority: value.toLowerCase(), hostname };
  } catch {
    return null;
  }
}

function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:', 'capacitor:', 'tauri:'].includes(url.protocol)) return null;
    if (!url.host || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname && url.pathname !== '/') return null;
    return url.origin === 'null' ? `${url.protocol}//${url.host}` : url.origin;
  } catch {
    return null;
  }
}

export function readServerAccessConfiguration(
  env: NodeJS.ProcessEnv = process.env,
): ServerAccessConfiguration {
  const host = (env.LISTENING_HOST?.trim() || '127.0.0.1').replace(/^\[|\]$/g, '').toLowerCase();
  if (!isIP(host) && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host))
    throw new Error('LISTENING_HOST 应为主机名或 IP 地址。');
  const token = env.LISTENING_ACCESS_TOKEN;
  if (token !== undefined && !/^[!-~]{32,256}$/.test(token))
    throw new Error('配对令牌需要 32–256 个可见 ASCII 字符，请使用随机令牌。');
  if (!loopback.has(host) && !token)
    throw new Error('启用非本机监听前，请先设置 LISTENING_ACCESS_TOKEN。');
  const configuredOrigins = list(env.LISTENING_ALLOWED_ORIGINS);
  if (configuredOrigins.length && !token)
    throw new Error('配置多端来源前，请先设置 LISTENING_ACCESS_TOKEN。');
  const origins = [
    ...devOrigins,
    ...list(env.LISTENING_WEB_ORIGIN),
    ...configuredOrigins,
    ...(token ? shellOrigins : []),
  ].map(normalizeOrigin);
  if (origins.some((origin) => origin === null))
    throw new Error('服务允许的来源应只包含协议、主机和端口。');
  const hostNames = list(env.LISTENING_ALLOWED_HOSTS);
  if (hostNames.length && !token)
    throw new Error('配置多端主机前，请先设置 LISTENING_ACCESS_TOKEN。');
  const allowedHosts = hostNames.map((value) => parseAuthority(value)?.authority);
  if (allowedHosts.some((value) => value === undefined))
    throw new Error('LISTENING_ALLOWED_HOSTS 应为逗号分隔的主机名或 IP，可包含端口。');
  return {
    host,
    tokenDigest: token ? digest(token) : null,
    allowedOrigins: new Set(origins as string[]),
    allowedHosts: new Set(allowedHosts as string[]),
  };
}

function deny(
  request: FastifyRequest,
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
) {
  reply
    .code(status)
    .header('Cache-Control', 'no-store')
    .send({ error: { code, message }, requestId: request.id });
  return false;
}

function requestIsApi(request: FastifyRequest) {
  return /^\/api(?:\/|\?|$)/.test(request.url);
}

function isLocalPeer(request: FastifyRequest) {
  const address = request.raw.socket.remoteAddress;
  // Fastify's in-process injection has no socket address. Real HTTP sockets always do.
  return !address || loopback.has(address) || address === '::ffff:127.0.0.1';
}

export function isLocalRequest(request: FastifyRequest) {
  const host = parseAuthority(request.headers.host ?? '');
  const origin = request.headers.origin;
  return Boolean(
    host &&
    loopback.has(host.hostname) &&
    isLocalPeer(request) &&
    (!origin ||
      normalizeOrigin(`http://${host.authority}`) === origin ||
      devOrigins.includes(origin)) &&
    request.headers.authorization === undefined &&
    !Object.keys(request.headers).some(
      (name) => name === 'forwarded' || name.startsWith('x-forwarded-'),
    ),
  );
}

function respondToPreflight(request: FastifyRequest, reply: FastifyReply, paired: boolean) {
  const method = request.headers['access-control-request-method'];
  const headers = list(String(request.headers['access-control-request-headers'] ?? '')).map(
    (header) => header.toLowerCase(),
  );
  if (
    !request.headers.origin ||
    typeof method !== 'string' ||
    !corsMethods.includes(method) ||
    headers.some((header) => !corsHeaders.includes(header))
  )
    return deny(request, reply, 403, 'forbidden_preflight', '不允许此跨站请求。');
  reply
    .header('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers')
    .header('Access-Control-Allow-Methods', corsMethods.join(', '))
    .header('Access-Control-Allow-Headers', corsHeaders.join(', '))
    .header('Access-Control-Max-Age', '300');
  if (paired && request.headers['access-control-request-private-network'] === 'true')
    reply.header('Access-Control-Allow-Private-Network', 'true');
  reply.code(204).send();
  return false;
}

export function authorizeServerRequest(
  config: ServerAccessConfiguration,
  tickets: AssetTickets,
  request: FastifyRequest,
  reply: FastifyReply,
): boolean {
  if (!request.url.startsWith('/') || request.url.startsWith('//'))
    return deny(request, reply, 400, 'invalid_request_target', '无效的请求路径。');
  const host = parseAuthority(request.headers.host ?? '');
  const paired = config.tokenDigest !== null;
  const localHost = host && loopback.has(host.hostname);
  if (
    !host ||
    (!localHost &&
      !(
        paired &&
        (config.allowedHosts.has(host.authority) ||
          config.allowedHosts.has(host.hostname) ||
          host.hostname === config.host ||
          (wildcard.has(config.host) && isIP(host.hostname)))
      ))
  )
    return deny(
      request,
      reply,
      403,
      'forbidden_host',
      paired ? '不允许此服务地址。' : '仅允许本机访问',
    );

  const origin = request.headers.origin;
  const sameHostOrigin =
    !!origin &&
    [`http://${host.authority}`, `https://${host.authority}`].map(normalizeOrigin).includes(origin);
  if (origin && !sameHostOrigin && !config.allowedOrigins.has(origin))
    return deny(request, reply, 403, 'forbidden_origin', '不允许此网页访问听写间数据。');
  const api = requestIsApi(request);
  reply.header('Referrer-Policy', 'no-referrer');
  if (api) {
    reply.header('Vary', 'Origin');
    if (origin)
      reply
        .header('Access-Control-Allow-Origin', origin)
        .header(
          'Access-Control-Expose-Headers',
          'Accept-Ranges, Content-Range, Content-Disposition, Content-Length',
        );
    if (request.method === 'OPTIONS') return respondToPreflight(request, reply, paired);
  }

  const localOrigin = !origin || sameHostOrigin || devOrigins.includes(origin);
  const forwarded =
    request.headers.forwarded ||
    request.headers['x-forwarded-for'] ||
    request.headers['x-forwarded-host'];
  const local = localHost && isLocalPeer(request) && localOrigin && !forwarded;
  if (!paired)
    return isLocalPeer(request) || deny(request, reply, 403, 'forbidden_host', '仅允许本机访问');
  // A local client that explicitly supplies a credential is testing or using pairing.
  if (!api || (local && request.headers.authorization === undefined)) return true;
  const bearer = /^Bearer ([!-~]{32,256})$/i.exec(request.headers.authorization ?? '')?.[1];
  if (bearer && config.tokenDigest && timingSafeEqual(digest(bearer), config.tokenDigest))
    return true;
  if (tickets.authorize(request, host.authority)) return true;
  reply.header('WWW-Authenticate', 'Bearer realm="EarScribe"');
  return deny(request, reply, 401, 'pairing_required', '请输入有效的配对令牌。');
}
