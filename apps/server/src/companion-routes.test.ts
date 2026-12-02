import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AssetTickets } from './companion-tickets.js';
import { readServerAccessConfiguration } from './server-access.js';
import { buildServer } from './server.js';
import type { FastifyRequest } from 'fastify';

const token = 'fixture-only-8faad645ed498ac91bbaf55f13c139ca';
const host = '192.0.2.50:4405';
const origin = 'https://localhost';
const paired = () =>
  readServerAccessConfiguration({
    LISTENING_HOST: '0.0.0.0',
    LISTENING_ACCESS_TOKEN: token,
    LISTENING_ALLOWED_ORIGINS: 'https://web.example.test',
    LISTENING_ALLOWED_HOSTS: 'learning.example.test',
  });
let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-companion-test-'));
});
afterEach(async () => {
  await built?.server.close();
  await rm(dir, { recursive: true, force: true });
});

async function start(access = paired()) {
  built = await buildServer({ dataDir: dir, access, serveWeb: false });
  return built.server;
}
const authorized = { host, origin, authorization: `Bearer ${token}` };

it('requires explicit pairing before serving on an external interface or accepting remote origins', () => {
  expect(() => readServerAccessConfiguration({ LISTENING_HOST: '0.0.0.0' })).toThrow(
    'LISTENING_ACCESS_TOKEN',
  );
  expect(() =>
    readServerAccessConfiguration({ LISTENING_ALLOWED_ORIGINS: 'https://web.example.test' }),
  ).toThrow();
  expect(() => readServerAccessConfiguration({ LISTENING_ACCESS_TOKEN: 'short' })).toThrow();
  expect(() =>
    readServerAccessConfiguration({
      LISTENING_ACCESS_TOKEN: token,
      LISTENING_ALLOWED_ORIGINS: '*',
    }),
  ).toThrow();
});

it('keeps the default API loopback-only, including Host and origin validation', async () => {
  const server = await start(readServerAccessConfiguration({}));
  expect((await server.inject('/api/v1/health')).statusCode).toBe(200);
  expect((await server.inject({ url: '/api/v1/health', headers: { host } })).statusCode).toBe(403);
  expect(
    (
      await server.inject({
        url: '/api/v1/health',
        headers: { host: '127.0.0.1:4405' },
        remoteAddress: '192.0.2.51',
      })
    ).statusCode,
  ).toBe(403);
  expect((await server.inject({ url: '/api/v1/health', headers: { origin } })).statusCode).toBe(
    403,
  );
});

it('allows configured CORS preflights, while still enforcing bearer on actual requests', async () => {
  const server = await start();
  const preflight = await server.inject({
    method: 'OPTIONS',
    url: '/api/v1/materials',
    headers: {
      host,
      origin,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization, range',
    },
  });
  expect(preflight.statusCode).toBe(204);
  expect(preflight.headers['access-control-allow-origin']).toBe(origin);
  expect(preflight.headers['access-control-allow-headers']).toContain('authorization');
  const noToken = await server.inject({ url: '/api/v1/materials', headers: { host, origin } });
  expect(noToken.statusCode).toBe(401);
  expect(noToken.headers['access-control-allow-origin']).toBe(origin);
  expect(noToken.json().error.code).toBe('pairing_required');
  const localWrongToken = await server.inject({
    url: '/api/v1/health',
    headers: { authorization: 'Bearer ' + 'x'.repeat(32) },
  });
  expect(localWrongToken.statusCode).toBe(401);
  const good = await server.inject({ url: '/api/v1/connection', headers: authorized });
  expect(good.statusCode).toBe(200);
  expect(good.json().data.mode).toBe('paired');
  expect(good.body).not.toContain(token);
  expect(good.headers['cache-control']).toContain('no-store');
});

it('rejects an unlisted origin and prevents proxy and forged localhost authentication bypass', async () => {
  const server = await start();
  for (const headers of [
    { ...authorized, origin: 'https://localhost.attacker.test' },
    { ...authorized, origin: 'null' },
    { ...authorized, host: 'rebound.example.test' },
  ]) {
    const result = await server.inject({ url: '/api/v1/health', headers });
    expect(result.statusCode).toBe(403);
    expect(result.headers['access-control-allow-origin']).toBeUndefined();
  }
  expect(
    (
      await server.inject({
        url: '/api/v1/health',
        headers: { host: 'localhost' },
        remoteAddress: '192.0.2.51',
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await server.inject({
        url: '/api/v1/health',
        headers: { host: 'localhost', 'x-forwarded-for': '192.0.2.51' },
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (await server.inject({ url: '/api/v1/health', headers: { host: 'learning.example.test' } }))
      .statusCode,
  ).toBe(401);
});

it('uses a media ticket for a true byte range, and never for data or mutations', async () => {
  const server = await start();
  const bytes = Buffer.from('1234567890');
  await writeFile(join(dir, 'media', 'fixture.wav'), bytes);
  built.runtime.store.put('media', 'fixture', {
    id: 'fixture',
    filename: 'fixture.wav',
    originalName: 'fixture.wav',
    mimeType: 'audio/wav',
    durationMs: 1000,
    size: bytes.length,
    sha256: 'a'.repeat(64),
    createdAt: new Date().toISOString(),
  });
  const { data } = (
    await server.inject({
      method: 'POST',
      url: '/api/v1/connection/asset-ticket',
      headers: authorized,
      payload: { kind: 'media' },
    })
  ).json();
  const range = await server.inject({
    url: `/api/v1/media/fixture?assetTicket=${data.ticket}`,
    headers: { host, range: 'bytes=1-3', origin },
  });
  expect(range.statusCode).toBe(206);
  expect(range.body).toBe('234');
  expect(range.headers['content-range']).toBe('bytes 1-3/10');
  expect(range.headers['cache-control']).toContain('no-store');
  for (const url of [
    '/api/v1/health',
    '/api/v1/backups/item/download',
    '/api/v1/media/fixture/waveform',
  ]) {
    expect(
      (await server.inject({ url: `${url}?assetTicket=${data.ticket}`, headers: { host } }))
        .statusCode,
    ).toBe(401);
  }
  expect(
    (
      await server.inject({
        method: 'DELETE',
        url: `/api/v1/media/fixture?assetTicket=${data.ticket}`,
        headers: { host },
      })
    ).statusCode,
  ).toBe(401);
});

it('renews a live media ticket without a URL change and expires download tickets by host and path', () => {
  let time = 0;
  const tickets = new AssetTickets(() => time);
  const auth = (path: string, ticket: string, authority = host) =>
    tickets.authorize(
      { method: 'GET', url: `${path}?assetTicket=${ticket}` } as FastifyRequest,
      authority,
    );
  const media = tickets.issue({ kind: 'media' }, host);
  const file = tickets.issue({ kind: 'download', path: '/exports/one/download' }, host);
  expect(auth('/api/v1/exports/one/download', file.ticket)).toBe(true);
  expect(auth('/api/v1/exports/two/download', file.ticket)).toBe(false);
  expect(auth('/api/v1/exports/one/download', file.ticket, '192.0.2.55:4405')).toBe(false);
  time = file.expiresAt;
  expect(auth('/api/v1/exports/one/download', file.ticket)).toBe(false);
  const renewed = tickets.issue({ kind: 'media', previousTicket: media.ticket }, host);
  expect(renewed.ticket).toBe(media.ticket);
  time = renewed.expiresAt;
  expect(auth('/api/v1/media/test', media.ticket)).toBe(false);
});
