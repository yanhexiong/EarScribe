import Fastify, {
  type FastifyError,
  type FastifyReply,
  type FastifyRequest,
  type HTTPMethods,
} from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { type Runtime } from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
import { registerTaskRoutes } from './task-routes.js';

describe('selected audio transcription preview route', () => {
  let runtime: Runtime;
  let dir: string;
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'listening-transcription-preview-'));
    runtime = await createRuntime(dir);
    configureTestModels(dir, { speech: { apiKey: 'test-key', model: 'test-asr' } });
    app = Fastify({ logger: false });
    app.setErrorHandler((error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
      const code = (error as Error & { code?: string }).code ?? 'request_failed';
      const status = code === 'not_found' ? 404 : code === 'conflict' ? 409 : 400;
      return reply.code(status).send({ error: { code, message: error.message } });
    });
    registerTaskRoutes(
      (method: HTTPMethods, path: string, handler: (request: FastifyRequest) => unknown) => {
        app.route({
          method,
          url: '/api/v1' + path,
          handler: (request: FastifyRequest) => handler(request),
        });
      },
      runtime,
    );
  });

  afterEach(async () => {
    await app.close();
    runtime.store.close();
    await rm(dir, { recursive: true, force: true });
  });

  function createMaterial(title: string, durationMs = 10_000) {
    runtime.store.put('media', 'media-' + title, {
      id: 'media-' + title,
      filename: 'unused.wav',
      originalName: 'unused.wav',
      mimeType: 'audio/wav',
      durationMs,
      size: 0,
      sha256: '0'.repeat(64),
      createdAt: new Date().toISOString(),
    });
    const lines = ['First sentence.', 'Second sentence.', 'Third sentence.'];
    let offset = 0;
    const initialSegments = lines.map((text) => {
      const start = offset;
      offset += text.length + 1;
      return {
        text,
        textStartOffset: start,
        textEndOffset: start + text.length,
        timeStartMs: null,
        timeEndMs: null,
        alignmentStatus: 'unmatched' as const,
        excludedFromExercises: false,
      };
    });
    return runtime.app.createMaterial({
      title,
      mediaId: 'media-' + title,
      durationMs,
      initialText: lines.join(' '),
      initialSegments,
    });
  }

  it('queues a bounded request for adjacent playable segments without changing the material', async () => {
    const detail = createMaterial('target');
    const before = runtime.app.getMaterialDetail(detail.material.id);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/materials/${detail.material.id}/transcription-preview`,
      payload: {
        materialRevisionId: detail.revision!.id,
        segmentIds: [detail.segments[1]!.id, detail.segments[0]!.id],
        startMs: 1000,
        endMs: 4500,
      },
    });

    expect(response.statusCode).toBe(200);
    const task = runtime.jobs.get(response.json().jobId)!;
    expect(task.type).toBe('transcribe_excerpt');
    expect(task.input).toMatchObject({
      materialId: detail.material.id,
      materialRevisionId: detail.revision!.id,
      segmentIds: [detail.segments[0]!.id, detail.segments[1]!.id],
      startMs: 1000,
      endMs: 4500,
    });
    runtime.jobs.cancel(task.id);
    const edited = await app.inject({
      method: 'PUT',
      url: `/api/v1/jobs/${task.id}/input`,
      payload: {
        input: { startMs: 1200, endMs: 4700 },
        expectedVersion: task.inputVersion,
      },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().input).toMatchObject({ startMs: 1200, endMs: 4700 });
    const invalidEdit = await app.inject({
      method: 'PUT',
      url: `/api/v1/jobs/${task.id}/input`,
      payload: {
        input: { endMs: 130_000 },
        expectedVersion: edited.json().inputVersion,
      },
    });
    expect(invalidEdit.statusCode).toBe(400);
    expect(runtime.app.getMaterialDetail(detail.material.id)).toEqual(before);
  });

  it('rejects gaps, foreign segments, and audio ranges beyond the clip limit', async () => {
    const target = createMaterial('target');
    const other = createMaterial('other');
    const post = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/materials/${target.material.id}/transcription-preview`,
        payload: { materialRevisionId: target.revision!.id, startMs: 0, endMs: 5000, ...payload },
      });

    const gap = await post({ segmentIds: [target.segments[0]!.id, target.segments[2]!.id] });
    const foreign = await post({ segmentIds: [other.segments[0]!.id] });
    const tooLong = await post({ segmentIds: [target.segments[0]!.id], endMs: 121_000 });

    expect(gap.statusCode).toBe(400);
    expect(gap.json().error.message).toContain('连续');
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json().error.message).toContain('不属于');
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error.message).toContain('120 秒');
    expect(runtime.jobs.list()).toHaveLength(0);
  });
});
