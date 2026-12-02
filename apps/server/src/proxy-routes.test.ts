import Fastify, {
  type FastifyError,
  type FastifyReply,
  type FastifyRequest,
  type HTTPMethods,
} from 'fastify';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Runtime } from '@listening/runtime';
import { registerNetworkProxyRoutes } from './proxy-routes.js';
import { openRequestScope } from './request-scope.js';

const directories: string[] = [];
let app: ReturnType<typeof Fastify> | undefined;

async function buildApi() {
  const dir = await mkdtemp(join(tmpdir(), 'listening-proxy-routes-'));
  directories.push(dir);
  app = Fastify({ logger: false });
  app.setErrorHandler((error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    const code =
      error instanceof z.ZodError
        ? 'validation_error'
        : ((error as Error & { code?: string }).code ?? 'request_failed');
    const status =
      code === 'conflict' ? 409 : code === 'validation_error' ? 400 : (error.statusCode ?? 500);
    return reply.code(status).send({ error: { code, message: error.message } });
  });
  const route = (
    method: HTTPMethods,
    url: string,
    handler: (request: FastifyRequest) => unknown | Promise<unknown>,
  ) =>
    app!.route({
      method,
      url: '/api/v1' + url,
      handler: async (request: FastifyRequest, reply: FastifyReply) => {
        const scope = openRequestScope(request, reply);
        try {
          return await handler(request);
        } finally {
          scope.close();
        }
      },
    });
  registerNetworkProxyRoutes(route, { dir } as unknown as Runtime);
  return { app, dir };
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('network proxy routes', () => {
  it('returns sanitized settings and stores updated credentials with version checks', async () => {
    const api = await buildApi();
    const initial = await api.app.inject('/api/v1/network-proxy');
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({
      version: 1,
      enabled: false,
      url: '',
      password: '',
      authConfigured: false,
      status: 'disabled',
    });

    const saved = await api.app.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: {
        expectedVersion: 1,
        enabled: true,
        bypassDomestic: false,
        url: 'socks5h://127.0.0.1:1080',
        username: 'proxy-user',
        password: 'private-secret',
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      version: 2,
      enabled: true,
      bypassDomestic: false,
      url: 'socks5h://127.0.0.1:1080',
      username: 'proxy-user',
      password: '',
      authConfigured: true,
      status: 'not_tested',
    });
    expect(JSON.parse(await readFile(join(api.dir, 'network.json'), 'utf8'))).toMatchObject({
      password: 'private-secret',
      bypassDomestic: false,
    });

    const stale = await api.app.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: { expectedVersion: 1, enabled: false, url: '' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('conflict');
  });

  it('retains blank passwords, requires explicit credential clearing, and records a failed test without exposing secrets', async () => {
    const api = await buildApi();
    await api.app.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: {
        expectedVersion: 1,
        enabled: true,
        url: 'http://127.0.0.1:1',
        username: 'user',
        password: 'password-do-not-return',
      },
    });
    const retained = await api.app.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: {
        expectedVersion: 2,
        enabled: true,
        url: 'http://127.0.0.1:1',
        username: '',
        password: '',
      },
    });
    expect(retained.json().authConfigured).toBe(true);
    expect(retained.json().password).toBe('');

    const result = await api.app.inject({ method: 'POST', url: '/api/v1/network-proxy/test' });
    expect(result.statusCode).toBe(200);
    expect(result.json().status).toBe('failed');
    expect(result.json().diagnostic).not.toContain('password-do-not-return');
    const current = await api.app.inject('/api/v1/network-proxy');
    expect(current.json()).toMatchObject({ status: 'failed', testedAt: expect.any(String) });

    const cleared = await api.app.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: {
        expectedVersion: 3,
        enabled: true,
        url: 'http://127.0.0.1:1',
        clearCredentials: true,
      },
    });
    expect(cleared.json().authConfigured).toBe(false);
  });

  it('rejects credentials embedded in the proxy URL and rejects unknown fields', async () => {
    const api = await buildApi();
    const embedded = await api.app.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: { expectedVersion: 1, enabled: true, url: 'http://user:pass@localhost:8080' },
    });
    expect(embedded.statusCode).toBe(400);
    const unknown = await api.app.inject({
      method: 'PUT',
      url: '/api/v1/network-proxy',
      payload: { expectedVersion: 1, enabled: false, url: '', secret: 'not-supported' },
    });
    expect(unknown.statusCode).toBe(400);
  });
});
