import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { EventEmitter } from 'node:events';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { ProviderError } from '@listening/providers';
import { SafeFetchError } from '@listening/sources';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import {
  beginRequestProcessing,
  markRequestCommitted,
  openRequestScope,
  readUpload,
  requestSignal,
} from './request-scope.js';
import { runRouteHandler } from './route-adapter.js';

vi.mock('../../../packages/runtime/src/video-picture.js', async (original) => ({
  ...(await original<object>()),
  videoFrame: vi.fn(async () => Buffer.from('fixture crop')),
}));
let dir: string;
let built: Awaited<ReturnType<typeof buildServer>> | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-long-operations-'));
});
afterEach(async () => {
  vi.useRealTimers();
  await built?.server.close();
  built = undefined;
  await rm(dir, { recursive: true, force: true });
});
const input = {
  region: { top: 0.72, bottom: 1, left: 0, right: 1 },
  lineFilter: 'english',
  timestampsMs: [1000],
};

function fakeRequestReply() {
  const requestRaw = Object.assign(new EventEmitter(), { complete: true, aborted: false });
  const replyRaw = Object.assign(new EventEmitter(), {
    writableFinished: false,
    destroyed: false,
  });
  return {
    request: { raw: requestRaw } as unknown as FastifyRequest,
    reply: { raw: replyRaw } as unknown as FastifyReply,
    requestRaw,
    replyRaw,
  };
}

describe('bounded interactive work', () => {
  it.each([
    ['timeout', 504],
    ['network', 502],
    ['http_status', 502],
  ] as const)('maps source %s failures to Chinese upstream errors', async (kind, status) => {
    built = await buildServer({
      dataDir: dir,
      serveWeb: false,
      subtitleOcrEngine: {
        name: 'fixture',
        recognize: async () => [],
        recognizeBatch: async () => {
          throw new SafeFetchError(kind, 'private upstream diagnostic');
        },
      },
    });
    const response = await built.server.inject({
      method: 'POST',
      url: '/api/v1/materials/fixture/subtitle-ocr/preview',
      payload: input,
    });
    expect(response.statusCode).toBe(status);
    expect(response.json().error.message).toContain('来源网站');
    expect(response.body).not.toContain('private upstream diagnostic');
  });
  it.each([
    ['timeout', undefined, 504, '超时'],
    ['http', 522, 502, '522'],
    ['invalid_response', undefined, 502, '格式'],
    ['configuration', undefined, 422, '配置'],
    ['unsupported_capability', undefined, 502, '图片'],
  ] as const)(
    'maps provider %s to an actionable Chinese HTTP response without retry',
    async (kind, status, expected, message) => {
      const recognizeBatch = vi.fn(async () => {
        throw new ProviderError(kind, 'private upstream diagnostic', { status, retryable: true });
      });
      built = await buildServer({
        dataDir: dir,
        serveWeb: false,
        subtitleOcrEngine: { name: 'fixture', recognize: async () => [], recognizeBatch },
      });
      const result = await built.server.inject({
        method: 'POST',
        url: '/api/v1/materials/fixture/subtitle-ocr/preview',
        payload: input,
      });
      expect(result.statusCode).toBe(expected);
      expect(result.json().error.message).toContain(message);
      expect(result.body).not.toContain('private upstream diagnostic');
      expect(recognizeBatch).toHaveBeenCalledTimes(1);
    },
  );

  it('aborts the actual OCR call when an HTTP client closes after sending the body', async () => {
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    let stopped!: () => void;
    const aborted = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    const recognizeBatch = vi.fn(
      (_images: Buffer[], signal?: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          signal!.addEventListener(
            'abort',
            () => {
              stopped();
              reject(signal!.reason);
            },
            { once: true },
          );
          started();
        }),
    );
    built = await buildServer({
      dataDir: dir,
      serveWeb: false,
      subtitleOcrEngine: { name: 'fixture', recognize: async () => [], recognizeBatch },
    });
    const base = await built.server.listen({ host: '127.0.0.1', port: 0 });
    const client = request(base + '/api/v1/materials/fixture/subtitle-ocr/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    client.on('error', () => undefined);
    client.end(JSON.stringify(input));
    await entered;
    client.destroy();
    await aborted;
    expect(recognizeBatch).toHaveBeenCalledTimes(1);
  });

  it('gives an upload its own deadline and starts processing time only after the body is read', () => {
    vi.useFakeTimers();
    const { request, reply, requestRaw, replyRaw } = fakeRequestReply();
    const scope = openRequestScope(request, reply, {
      uploadTimeoutMs: 10 * 60_000,
      processingTimeoutMs: 30_000,
    });
    vi.advanceTimersByTime(56_000);
    expect(scope.signal.aborted).toBe(false);
    scope.beginProcessing();
    vi.advanceTimersByTime(30_000);
    expect(scope.signal.reason).toMatchObject({ statusCode: 504, code: 'operation_timeout' });
    scope.close();
    expect(requestRaw.listenerCount('close')).toBe(0);
    expect(replyRaw.listenerCount('close')).toBe(0);
  });

  it('does not apply an operation deadline to ordinary CRUD requests', () => {
    vi.useFakeTimers();
    const { request, reply } = fakeRequestReply();
    const scope = openRequestScope(request, reply);
    vi.advanceTimersByTime(10 * 60_000);
    expect(scope.signal.aborted).toBe(false);
    scope.close();
  });

  it('does not turn a committed SQLite task into cancellation failure during cleanup', async () => {
    vi.useFakeTimers();
    built = await buildServer({ dataDir: dir, serveWeb: false });
    const { request, reply, replyRaw } = fakeRequestReply();
    const recordId = 'committed-event';
    let signal!: AbortSignal;
    let failCleanup!: (error: Error) => void;
    const cleanup = new Promise<void>((_resolve, reject) => (failCleanup = reject));
    const pending = runRouteHandler(request, reply, { processingTimeoutMs: 1000 }, async () => {
      signal = requestSignal(request);
      const record = {
        id: recordId,
        sessionId: 'session-fixture',
        type: 'replay',
        at: new Date().toISOString(),
      };
      built!.runtime.store.transaction(() => built!.runtime.store.put('events', recordId, record));
      markRequestCommitted(request);
      replyRaw.emit('close');
      await cleanup.catch(() => undefined);
      return { saved: true };
    });
    vi.advanceTimersByTime(1000);
    failCleanup(new Error('temporary cleanup failed'));
    await expect(pending).resolves.toEqual({ saved: true });
    expect(built.runtime.store.get('events', recordId)).toMatchObject({ id: recordId });
    expect(signal.aborted).toBe(false);
  });

  it('does not persist a SQLite task when its request deadline expires before commit', async () => {
    vi.useFakeTimers();
    built = await buildServer({ dataDir: dir, serveWeb: false });
    const { request, reply } = fakeRequestReply();
    const recordId = 'precommit-event';
    expect(built.runtime.store.get('events', recordId)).toBeUndefined();
    let signal!: AbortSignal;
    const pending = runRouteHandler(request, reply, { processingTimeoutMs: 1000 }, async () => {
      signal = requestSignal(request);
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return built!.runtime.store.transaction(() =>
        built!.runtime.store.put('events', recordId, { id: recordId }),
      );
    });
    const outcome = pending.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    await expect(outcome).resolves.toMatchObject({
      ok: false,
      error: { code: 'operation_timeout', statusCode: 504 },
    });
    expect(built.runtime.store.get('events', recordId)).toBeUndefined();
  });

  it('preserves a handler error when the client disconnects before commit', async () => {
    const { request, reply, replyRaw } = fakeRequestReply();
    const businessError = new Error('domain conflict');
    const pending = runRouteHandler(request, reply, {}, async () => {
      replyRaw.emit('close');
      throw businessError;
    });
    await expect(pending).rejects.toBe(businessError);
  });

  it('maps an aborted upload stream to the Chinese request deadline', async () => {
    built = await buildServer({ dataDir: dir, serveWeb: false });
    built.server.route({
      method: 'POST',
      url: '/api/v1/test/upload-timeout',
      handler: (request, reply) =>
        runRouteHandler(request, reply, { uploadTimeoutMs: 1000 }, async () => {
          const file = await request.file();
          if (!file) throw new Error('missing file');
          await readUpload(file.file, requestSignal(request));
          return { received: true };
        }),
    });

    const base = await built.server.listen({ host: '127.0.0.1', port: 0 });
    const boundary = 'request-timeout-boundary';
    const prefix =
      `--${boundary}\r\n` +
      'Content-Disposition: form-data; name="file"; filename="slow.txt"\r\n' +
      'Content-Type: text/plain\r\n\r\n';
    const client = request(base + '/api/v1/test/upload-timeout', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
      client.on('error', reject);
      client.on('response', (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
        );
      });
    });
    client.write(prefix + 'partial body');

    const result = await response;
    client.destroy();
    expect(result.status).toBe(504);
    expect(result.body).toContain('"code":"upload_timeout"');
    expect(result.body).toContain('上传超过 1 秒');
    expect(result.body).not.toContain('The operation was aborted');
  });

  it('accepts a slow multipart body beyond 55 seconds on a real socket', async () => {
    vi.useFakeTimers();
    built = await buildServer({ dataDir: dir, serveWeb: false });
    let receivedFirstChunk!: () => void;
    const firstChunk = new Promise<void>((resolve) => (receivedFirstChunk = resolve));
    built.server.route({
      method: 'POST',
      url: '/api/v1/test/slow-multipart',
      handler: (request, reply) =>
        runRouteHandler(
          request,
          reply,
          { uploadTimeoutMs: 10 * 60_000, processingTimeoutMs: 1000 },
          async () => {
            const file = await request.file();
            if (!file) throw new Error('missing file');
            const chunks: Buffer[] = [];
            for await (const chunk of file.file) {
              chunks.push(Buffer.from(chunk));
              receivedFirstChunk();
            }
            beginRequestProcessing(request);
            const bytes = Buffer.concat(chunks);
            markRequestCommitted(request);
            return { data: { bytes: bytes.toString() }, requestId: request.id };
          },
        ),
    });
    const base = await built.server.listen({ host: '127.0.0.1', port: 0 });
    const boundary = 'request-outcome-boundary';
    const prefix =
      `--${boundary}\r\n` +
      'Content-Disposition: form-data; name="file"; filename="slow.txt"\r\n' +
      'Content-Type: text/plain\r\n\r\n';
    let client!: ReturnType<typeof request>;
    const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
      client = request(base + '/api/v1/test/slow-multipart', {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      });
      client.on('error', reject);
      client.on('response', (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
        );
      });
      client.write(prefix + 'first');
    });
    await firstChunk;
    setTimeout(() => client.end('second\r\n--' + boundary + '--\r\n'), 56_000);
    await vi.advanceTimersByTimeAsync(56_000);
    const result = await response;
    expect(result.status).toBe(200);
    expect(result.body).toContain('firstsecond');
  });

  it('queues a backup immediately and exposes its task to the existing jobs API', async () => {
    built = await buildServer({ dataDir: dir, serveWeb: false });
    const create = vi.spyOn(built.runtime.backups, 'create');
    const response = await built.server.inject({ method: 'POST', url: '/api/v1/backups' });
    expect(response.statusCode).toBe(202);
    expect(create).not.toHaveBeenCalled();
    const task = await built.server.inject('/api/v1/jobs/' + response.json().data.jobId);
    expect(task.json().data).toMatchObject({ type: 'backup', status: 'queued' });
  });
});
