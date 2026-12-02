import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import { registerErrorHandler, type UnhandledRequestLog } from './error-handler.js';

const servers: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
function build() {
  const server = Fastify({ logger: false });
  const logs: UnhandledRequestLog[] = [];
  registerErrorHandler(server, (entry) => logs.push(entry));
  servers.push(server);
  return { server, logs };
}

it('returns a Chinese 500 with an error id, retaining private failure details only in redacted logs', async () => {
  const { server, logs } = build();
  server.get('/broken', () => {
    throw new Error('Cannot open /private/listening.sqlite password=synthetic-secret', {
      cause: new Error('Bearer synthetic-token'),
    });
  });
  const response = await server.inject('/broken?token=synthetic-query-secret');
  expect(response.statusCode).toBe(500);
  const body = response.json();
  expect(body.error.code).toBe('internal_error');
  expect(body.error.message).toContain('服务处理失败');
  expect(body.error.message).toContain(body.error.errorId);
  expect(body.error.errorId).toMatch(/^[a-f0-9-]{36}$/);
  expect(response.body).not.toMatch(
    /private|sqlite|synthetic-secret|synthetic-token|stack|details/,
  );
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({
    event: 'unhandled_request_error',
    errorId: body.error.errorId,
    requestId: body.requestId,
    method: 'GET',
    path: '/broken',
  });
  expect(logs[0].message).toContain('/private/listening.sqlite');
  expect(logs[0].stack).toContain('Cannot open');
  expect(logs[0].cause).toContain('Bearer [已隐藏]');
  expect(JSON.stringify(logs)).not.toMatch(
    /synthetic-secret|synthetic-token|synthetic-query-secret/,
  );
});

it('does not trust arbitrary exception status or validation-looking code fields', async () => {
  const { server, logs } = build();
  server.get('/broken', () => {
    throw Object.assign(new Error('internal implementation detail'), {
      statusCode: 400,
      code: 'validation_error',
    });
  });
  const response = await server.inject('/broken');
  expect(response.statusCode).toBe(500);
  expect(response.body).not.toContain('internal implementation detail');
  expect(logs).toHaveLength(1);
});

it('keeps Zod and Fastify request validation at 400 without treating it as an internal failure', async () => {
  const { server, logs } = build();
  server.post('/validated', (request) =>
    z.object({ title: z.string().min(1) }).parse(request.body),
  );
  const invalid = await server.inject({
    method: 'POST',
    url: '/validated',
    payload: { title: '' },
  });
  expect(invalid.statusCode).toBe(400);
  expect(invalid.json().error).toMatchObject({ code: 'validation_error' });
  expect(invalid.json().error.message).toContain('请求参数不正确');
  const malformed = await server.inject({
    method: 'POST',
    url: '/validated',
    headers: { 'content-type': 'application/json' },
    payload: '{"title":',
  });
  expect(malformed.statusCode).toBe(400);
  expect(malformed.json().error.code).toBe('validation_error');
  expect(logs).toEqual([]);
});

it.each([
  ['not_found', 404],
  ['conflict', 409],
  ['validation_error', 400],
] as const)('preserves intentional domain error %s', async (code, status) => {
  const { server, logs } = build();
  server.get('/known', () => {
    throw new DomainError(code, '可操作的领域提示', { field: 'title' });
  });
  const response = await server.inject('/known');
  expect(response.statusCode).toBe(status);
  expect(response.json().error).toEqual({
    code,
    message: '可操作的领域提示',
    details: { field: 'title' },
  });
  expect(logs).toEqual([]);
});
