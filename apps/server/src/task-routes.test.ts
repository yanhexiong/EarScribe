import Fastify, { type HTTPMethods, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@listening/storage';
import { JobQueue } from '@listening/runtime';
import type { Runtime } from '@listening/runtime';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTaskRoutes } from './task-routes.js';

function buildTaskApi(
  options: { onDelete?: (job: ReturnType<JobQueue<{}>['remove']>) => Promise<void> } = {},
) {
  const store = new SqliteStore(':memory:', () => ({}));
  const jobs = new JobQueue(store);
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, _request, reply) => {
    const code = (error as Error & { code?: string }).code ?? 'request_failed';
    const status =
      code === 'not_found'
        ? 404
        : ['conflict', 'invalid_transition', 'system_task'].includes(code)
          ? 409
          : 400;
    return reply.code(status).send({
      error: { code, message: error instanceof Error ? error.message : 'request_failed' },
    });
  });
  registerTaskRoutes(
    (
      method: HTTPMethods,
      path: string,
      handler: (request: FastifyRequest) => unknown | Promise<unknown>,
    ) => {
      app.route({ method, url: '/api/v1' + path, handler: (request) => handler(request) });
    },
    { jobs, dir: join(tmpdir(), 'listening-task-routes-' + randomUUID()) } as unknown as Runtime,
    options,
  );
  return { app, store, jobs };
}

describe('task lifecycle routes', () => {
  let built: ReturnType<typeof buildTaskApi> | undefined;
  afterEach(async () => {
    await built?.app.close();
    built?.store.close();
    built = undefined;
  });

  it('starts, stops, edits with a version check, restarts, and fences an old worker on deletion', async () => {
    let cleaned: string | undefined;
    built = buildTaskApi({
      onDelete: async (job) => {
        cleaned = job.id;
      },
    });
    const draft = built.jobs.createDraft('url_import', {
      url: 'https://www.youtube.com/watch?v=old',
      kind: 'video',
      title: 'Old title',
      language: 'en',
      audioUrl: 'https://audio.example.test/old.mp3',
      transcriptUrl: 'https://captions.example.test/en.vtt',
    });

    const started = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${draft.id}/start`,
    });
    expect(started.statusCode).toBe(200);
    expect(started.json().status).toBe('queued');
    const first = built.jobs.claim()!;

    const stopped = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${draft.id}/stop`,
    });
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json().status).toBe('cancelled');
    expect(stopped.json().history[0]).toMatchObject({ status: 'cancelled', attempt: 1 });
    expect(() => built!.jobs.update(draft.id, { status: 'succeeded' }, first.runId)).toThrow(
      '失效',
    );

    const invalid = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${draft.id}/restart`,
      payload: {
        input: { url: 'http://127.0.0.1/private', mediaUpload: '/etc/passwd' },
        expectedVersion: 1,
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.message).toContain('不可修改');

    const restarted = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${draft.id}/restart`,
      payload: {
        input: { url: 'https://www.youtube.com/watch?v=new', title: 'New title', audioUrl: '' },
        expectedVersion: 1,
      },
    });
    expect(restarted.statusCode).toBe(200);
    expect(restarted.json()).toMatchObject({ status: 'queued', inputVersion: 2, attempts: 1 });
    expect(restarted.json().input).toMatchObject({ url: 'https://www.youtube.com/watch?v=new' });
    expect(restarted.json().input).not.toHaveProperty('audioUrl');
    expect(restarted.json().history).toHaveLength(1);

    const conflict = await built.app.inject({
      method: 'PUT',
      url: `/api/v1/jobs/${draft.id}/input`,
      payload: { input: { title: 'Stale' }, expectedVersion: 1 },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('conflict');

    const second = built.jobs.claim()!;
    const deleted = await built.app.inject({ method: 'DELETE', url: `/api/v1/jobs/${draft.id}` });
    expect(deleted.statusCode).toBe(200);
    expect(built.jobs.get(draft.id)).toBeUndefined();
    expect(cleaned).toBe(draft.id);
    expect(() => built!.jobs.assertActive(draft.id, second.runId)).toThrow('失效');
  });

  it('validates task creation and the merged input before allowing a draft to run', async () => {
    built = buildTaskApi();
    const invalidProtocol = await built.app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      payload: { type: 'url_import', input: { url: 'http://example.test/story', language: 'en' } },
    });
    expect(invalidProtocol.statusCode).toBe(400);

    const invalidLanguage = await built.app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      payload: {
        type: 'url_import',
        input: { url: 'https://example.test/story', language: 'en!' },
      },
    });
    expect(invalidLanguage.statusCode).toBe(400);

    const unsupportedType = await built.app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      payload: { type: 'local_import', input: { title: 'Bad', mediaUpload: '/private/path' } },
    });
    expect(unsupportedType.statusCode).toBe(400);

    const created = await built.app.inject({
      method: 'POST',
      url: '/api/v1/jobs',
      payload: {
        type: 'url_import',
        input: {
          url: 'https://www.bilibili.com/video/BV1AqaE6kES6',
          kind: 'video',
          language: 'en',
          title: '',
          ruleId: '',
          audioUrl: '',
          transcriptUrl: '',
        },
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().task.status).toBe('draft');
    expect(created.json().task.input).not.toHaveProperty('title');
    expect(created.json().task.input).not.toHaveProperty('audioUrl');
    expect(created.json().task.input).not.toHaveProperty('transcriptUrl');
    expect(created.json().task.input).not.toHaveProperty('ruleId');
  });

  it('does not allow task input edits to combine AI with evidence selection', async () => {
    built = buildTaskApi();
    const job = built.jobs.createDraft('generate', {
      materialId: 'material-a',
      mode: 'comprehensive',
      ratio: 0.2,
      useAI: false,
      selector: 'rules',
      difficulty: 'medium',
      transcribe: false,
    });
    const response = await built.app.inject({
      method: 'PUT',
      url: `/api/v1/jobs/${job.id}/input`,
      payload: {
        input: { useAI: true, selector: 'evidence' },
        expectedVersion: job.inputVersion,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toContain('AI 挖空暂不支持按音频证据选择');
    expect(built.jobs.get(job.id)?.input).toMatchObject({ useAI: false, selector: 'rules' });
  });

  it('hides private upload references and signed OCR URLs from task and run history', async () => {
    built = buildTaskApi();
    const job = built.jobs.enqueue('ocr_import', {
      uploadFile: 'ocr-abc123.pdf',
      originalName: 'lesson.pdf',
    });
    const claimed = built.jobs.claim()!;
    built.jobs.checkpoint(job.id, 'externalPending', true, claimed.runId);
    built.jobs.checkpoint(
      job.id,
      'ocrTaskRef',
      {
        mode: 'upload',
        uploadUrl: 'https://upload.example.test/file?signature=secret-value',
      },
      claimed.runId,
    );

    const visible = await built.app.inject({ method: 'GET', url: `/api/v1/jobs/${job.id}` });
    expect(visible.statusCode).toBe(200);
    expect(visible.json().input).toMatchObject({
      hasDocumentUpload: true,
      originalName: 'lesson.pdf',
    });
    expect(JSON.stringify(visible.json())).not.toContain('uploadFile');
    expect(JSON.stringify(visible.json())).not.toContain('secret-value');
    expect(visible.json().history[0].input.hasDocumentUpload).toBe(true);

    const stopped = await built.app.inject({ method: 'POST', url: `/api/v1/jobs/${job.id}/stop` });
    expect(stopped.json().stage).toContain('OCR 可能仍在服务端处理');
  });

  it('keeps standalone audio analysis jobs stoppable, restartable, retryable, and deletable', async () => {
    built = buildTaskApi();
    const job = built.jobs.enqueue('analyze_audio', {
      materialId: 'material-audio-regions',
      title: 'Long interview',
    });

    const firstStop = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${job.id}/stop`,
    });
    expect(firstStop.statusCode).toBe(200);
    expect(firstStop.json()).toMatchObject({ type: 'analyze_audio', status: 'cancelled' });

    const restarted = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${job.id}/restart`,
    });
    expect(restarted.statusCode).toBe(200);
    expect(restarted.json()).toMatchObject({ type: 'analyze_audio', status: 'queued' });

    const secondStop = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${job.id}/stop`,
    });
    expect(secondStop.statusCode).toBe(200);
    const retried = await built.app.inject({ method: 'POST', url: `/api/v1/jobs/${job.id}/retry` });
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ type: 'analyze_audio', status: 'queued' });

    const deleted = await built.app.inject({ method: 'DELETE', url: `/api/v1/jobs/${job.id}` });
    expect(deleted.statusCode).toBe(200);
    expect(built.jobs.get(job.id)).toBeUndefined();
  });

  it('blocks user cancellation and deletion of maintenance tasks while allowing retry', async () => {
    built = buildTaskApi();
    const job = built.jobs.enqueue('derived_rebuild', { generation: 'fingerprint-v1' });

    const blockedActions = [
      { method: 'POST', url: `/api/v1/jobs/${job.id}/stop` },
      { method: 'POST', url: `/api/v1/jobs/${job.id}/cancel` },
      { method: 'DELETE', url: `/api/v1/jobs/${job.id}` },
    ] as const;
    for (const action of blockedActions) {
      const response = await built.app.inject(action);
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toMatchObject({
        code: 'system_task',
        message: '系统维护任务不能由用户取消或删除',
      });
      expect(built.jobs.get(job.id)?.status).toBe('queued');
    }

    await built.jobs.update(job.id, { status: 'failed', error: '模拟重建失败' });
    const retried = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${job.id}/retry`,
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ type: 'derived_rebuild', status: 'queued' });
  });

  it('preserves processing option snapshots on retry and accepts replacements on restart', async () => {
    built = buildTaskApi();
    const original = { splitOnCommas: true, maxSentenceWords: 7 };
    const job = built.jobs.enqueue('process_text', {
      materialId: 'material-one',
      materialRevisionId: 'revision-one',
      processingOptions: original,
    });

    await built.app.inject({ method: 'POST', url: `/api/v1/jobs/${job.id}/stop` });
    const retried = await built.app.inject({ method: 'POST', url: `/api/v1/jobs/${job.id}/retry` });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().input.processingOptions).toEqual(original);

    await built.app.inject({ method: 'POST', url: `/api/v1/jobs/${job.id}/stop` });
    const invalid = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${job.id}/restart`,
      payload: {
        input: { processingOptions: { splitOnCommas: false, maxSentenceWords: 201 } },
        expectedVersion: retried.json().inputVersion,
      },
    });
    expect(invalid.statusCode).toBe(400);

    const restarted = await built.app.inject({
      method: 'POST',
      url: `/api/v1/jobs/${job.id}/restart`,
      payload: {
        input: { processingOptions: { splitOnCommas: false, maxSentenceWords: 12 } },
        expectedVersion: retried.json().inputVersion,
      },
    });
    expect(restarted.statusCode).toBe(200);
    expect(restarted.json().input.processingOptions).toEqual({
      splitOnCommas: false,
      maxSentenceWords: 12,
    });
    expect(restarted.json().inputVersion).toBe(retried.json().inputVersion + 1);
  });

  it('lists and polls fractional measured progress without rounding persisted seconds', async () => {
    built = buildTaskApi();
    const job = built.jobs.enqueue('subtitle_ocr', { materialId: 'material-fractional' });
    const claimed = built.jobs.claim()!;
    if (!claimed.runId) throw new Error('Claimed fixture task must have a runId');
    const now = new Date().toISOString();
    const measuredSeconds = 545.2373125;
    const progress = {
      runId: claimed.runId,
      startedAt: now,
      updatedAt: now,
      currentStepKey: 'alignment',
      steps: [
        {
          key: 'alignment',
          label: '声学对齐',
          status: 'running' as const,
          startedAt: now,
          updatedAt: now,
          completedUnits: measuredSeconds,
          totalUnits: measuredSeconds,
          unitLabel: '秒',
        },
      ],
    };
    built.jobs.updateProgress(job.id, { progress }, claimed.runId);
    const listed = await built.app.inject({ method: 'GET', url: '/api/v1/jobs' });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()[0].progress).toEqual(progress);
    const polled = await built.app.inject({
      method: 'GET',
      url: `/api/v1/jobs/${job.id}?view=summary`,
    });
    expect(polled.statusCode).toBe(200);
    expect(polled.json().progress).toEqual(progress);
    expect(built.jobs.get(job.id)?.progress).toEqual(progress);
  });

  it('serves bounded job summaries for list polling and complete results only on explicit detail reads', async () => {
    built = buildTaskApi();
    const longText = 'recognized words '.repeat(20_000);
    const job = built.jobs.enqueue('transcribe_excerpt', {
      materialId: 'material-long',
      title: 'Long LTT',
      text: longText,
      sourceUrl: 'https://example.test/private?token=must-not-appear',
    });
    const claimed = built.jobs.claim()!;
    built.jobs.setCheckpoints(
      job.id,
      {
        ocrRetries: Array.from({ length: 120 }, (_, index) => ({
          retry: index + 1,
          detail: 'private retry detail '.repeat(100),
        })),
        ocrWarnings: ['private warning '.repeat(100)],
        externalPending: false,
        'ocr-frames-large': [{ text: 'private frame output '.repeat(1000) }],
      },
      claimed.runId,
    );
    built.jobs.update(
      job.id,
      {
        status: 'succeeded',
        output: {
          materialId: 'material-long',
          revisionId: 'revision-long',
          text: longText,
          model: 'fixture-model',
          warnings: ['private output warning'],
        },
      },
      claimed.runId,
    );

    const listed = await built.app.inject({ method: 'GET', url: '/api/v1/jobs' });
    const summary = listed.json().find((entry: { id: string }) => entry.id === job.id);
    expect(listed.statusCode).toBe(200);
    expect(summary).toMatchObject({
      id: job.id,
      status: 'succeeded',
      historyCount: 1,
      inputSummary: { materialId: 'material-long', title: 'Long LTT' },
      outputSummary: {
        shape: 'object',
        fields: { materialId: 'material-long', revisionId: 'revision-long' },
        arrayLengths: { warnings: 1 },
      },
      checkpointSummary: { externalPending: false, retryCount: 120, warningCount: 1 },
    });
    expect(summary).not.toHaveProperty('input');
    expect(summary).not.toHaveProperty('output');
    expect(summary).not.toHaveProperty('checkpoints');
    expect(summary).not.toHaveProperty('history');
    expect(JSON.stringify(summary)).not.toContain('private');

    const selectedSummary = await built.app.inject({
      method: 'GET',
      url: `/api/v1/jobs/${job.id}?view=summary`,
    });
    expect(selectedSummary.json()).toEqual(summary);

    const detail = await built.app.inject({ method: 'GET', url: `/api/v1/jobs/${job.id}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().output.text).toBe(longText);
    expect(detail.json().history).toHaveLength(1);
    expect(detail.json().checkpoints.ocrWarnings).toEqual(['private warning '.repeat(100)]);
    expect(detail.json().checkpoints).not.toHaveProperty('ocr-frames-large');
  });
});
