import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import { builtInSourceProfiles } from '@listening/sources';
import {
  builtinParserRules,
  readMaterialProcessingOptions,
  saveMaterialProcessingOptions,
  type Runtime,
} from '@listening/runtime';
let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;
function wav(seconds = 2) {
  const rate = 8000;
  const count = rate * seconds;
  const b = Buffer.alloc(44 + count * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++)
    b.writeInt16LE(Math.round(Math.sin((i / rate) * 440 * 2 * Math.PI) * 1000), 44 + i * 2);
  return b;
}
async function seed(runtime: Runtime, text = 'I have two dogs because they are friendly.') {
  const mediaId = 'fixture-media';
  const bytes = wav(4);
  await writeFile(join(dir, 'media', 'fixture.wav'), bytes);
  runtime.store.put('media', mediaId, {
    id: mediaId,
    filename: 'fixture.wav',
    originalName: 'fixture.wav',
    mimeType: 'audio/wav',
    durationMs: 4000,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    createdAt: new Date().toISOString(),
  });
  const material = runtime.app.createMaterial({
    title: 'Fixture story',
    mediaId,
    durationMs: 4000,
    initialText: text,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: 0,
        timeEndMs: 4000,
        alignmentStatus: 'manual',
      },
    ],
  });
  runtime.app.publishRevision(material.revision!.id, material.revision!.version);
  const seg = material.segments[0];
  const ex = runtime.app.createExerciseDraft({
    materialId: material.material.id,
    materialRevisionId: material.revision!.id,
    title: 'Fixture exercise',
    segmentIds: [seg.id],
    blanks: [
      {
        segmentId: seg.id,
        startOffset: text.indexOf('dogs'),
        endOffset: text.indexOf('dogs') + 4,
        partOfSpeechHint: 'noun',
        metadataSource: 'user',
        targetLemma: 'dog',
      },
      {
        segmentId: seg.id,
        startOffset: text.indexOf('because'),
        endOffset: text.indexOf('because') + 7,
      },
    ],
  });
  runtime.app.publishExerciseVersion(ex.exerciseVersion.id, ex.exerciseVersion.version);
  return { material, seg, ex };
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-api-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await built?.server.close();
  await rm(dir, { recursive: true, force: true });
});
describe('local API with real SQLite and domain adapters', () => {
  it('ignores unsupported batch keys on the public error groups query', async () => {
    const response = await built.server.inject('/api/v1/error-groups?keys=dog');
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual([]);
  });

  it.each([
    ['/api/v1/stats', 'statistics'],
    ['/api/v1/error-groups', 'history'],
    ['/api/v1/error-groups/missing', 'history'],
    ['/api/v1/errors', 'history'],
  ])('returns rebuilding instead of an empty result from %s', async (url, name) => {
    built.runtime.store.transaction(() =>
      built.runtime.store.derivedRegistry.invalidateAll(built.runtime.store.db),
    );
    const response = await built.server.inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json();
    expect(body.data).toBeNull();
    expect(body.rebuilding).toMatchObject({
      name,
      message: '正在整理历史记录（0%）',
      progressPercent: 0,
    });
    expect(body.requestId).toEqual(expect.any(String));
  });

  it('keeps draft transcript migration separate from authoring new blanks', async () => {
    const { material, seg, ex } = await seed(built.runtime);
    const draft = built.runtime.app.forkExerciseDraft(ex.exerciseVersion.id);
    const revision = built.runtime.app.createRevision(material.material.id, {
      correctedText: seg.text,
      transcriptKind: 'edited',
      status: 'needs_review',
      segments: [
        {
          text: seg.text,
          textStartOffset: 0,
          textEndOffset: seg.text.length,
          timeStartMs: 0,
          timeEndMs: 4000,
          alignmentStatus: 'manual',
        },
      ],
    });
    const segment = built.runtime.app.getMaterialDetail(material.material.id).segments[0]!;
    const input = {
      expectedVersion: draft.exerciseVersion.version,
      materialRevisionId: revision.id,
      title: 'Migrated draft',
      mode: 'manual',
      status: 'draft',
      generationSettings: {},
      segmentIds: [segment.id],
      blanks: draft.blanks.map((blank) => ({
        segmentId: segment.id,
        startOffset: blank.startOffset,
        endOffset: blank.endOffset,
        acceptedAnswers: blank.acceptedAnswers,
      })),
    };
    const url = `/api/v1/exercises/${draft.exerciseVersion.id}`;
    const generation = built.runtime.jobs.createDraft('generate', {
      materialId: material.material.id,
      materialRevisionId: revision.id,
    });
    const startTask = () =>
      built.server.inject({
        method: 'POST',
        url: `/api/v1/jobs/${generation.id}/start`,
        payload: {},
      });
    expect((await startTask()).statusCode).toBe(400);
    expect((await built.server.inject({ method: 'PATCH', url, payload: input })).statusCode).toBe(
      400,
    );
    const migrated = await built.server.inject({
      method: 'POST',
      url: url + '/rebase',
      payload: input,
    });
    expect(migrated.statusCode).toBe(200);
    const changed = {
      ...input,
      expectedVersion: migrated.json().data.exerciseVersion.version,
      blanks: [
        {
          segmentId: segment.id,
          startOffset: seg.text.indexOf('friendly'),
          endOffset: seg.text.indexOf('friendly') + 8,
        },
      ],
    };
    expect(
      (await built.server.inject({ method: 'POST', url: url + '/rebase', payload: changed }))
        .statusCode,
    ).toBe(400);
    expect((await built.server.inject({ method: 'PATCH', url, payload: changed })).statusCode).toBe(
      400,
    );
    built.runtime.app.publishRevision(revision.id, revision.version);
    expect((await startTask()).statusCode).toBe(200);
    const combined = built.runtime.jobs.createDraft('generate', {
      materialId: material.material.id,
      materialRevisionId: revision.id,
      transcribe: true,
    });
    expect(
      (
        await built.server.inject({
          method: 'POST',
          url: `/api/v1/jobs/${combined.id}/start`,
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
    expect((await built.server.inject({ method: 'PATCH', url, payload: changed })).statusCode).toBe(
      200,
    );
  });
  it('discards an unpublished exercise draft with an expected-version check', async () => {
    const { ex } = await seed(built.runtime);
    const draft = built.runtime.app.forkExerciseDraft(ex.exerciseVersion.id);
    const url = `/api/v1/exercises/${draft.exerciseVersion.id}/discard`;

    const discarded = await built.server.inject({
      method: 'POST',
      url,
      payload: { expectedVersion: draft.exerciseVersion.version },
    });
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json().data).toMatchObject({
      id: draft.exerciseVersion.id,
      status: 'archived',
      version: draft.exerciseVersion.version + 1,
      blankIds: draft.exerciseVersion.blankIds,
    });
    expect(
      built.runtime.store
        .readFullSnapshot()
        .blanks.filter((blank) => blank.exerciseVersionId === draft.exerciseVersion.id),
    ).toHaveLength(draft.blanks.length);

    const stale = await built.server.inject({
      method: 'POST',
      url,
      payload: { expectedVersion: draft.exerciseVersion.version },
    });
    expect(stale.statusCode).toBe(409);

    const published = await built.server.inject({
      method: 'POST',
      url: `/api/v1/exercises/${ex.exerciseVersion.id}/discard`,
      payload: { expectedVersion: ex.exerciseVersion.version },
    });
    expect(published.statusCode).toBe(409);
  });

  it('manages parser plugins with versions and accepts explicit URL import jobs', async () => {
    const server = built.server;
    expect((await server.inject('/api/v1/parser-rules')).json().data.length).toBeGreaterThan(0);
    const rule = {
      id: 'custom-lesson',
      name: 'My lessons',
      description: 'fixture',
      version: 1,
      hosts: ['example.com'],
      contentSelector: '#transcript',
      excludeSelectors: ['nav'],
      titleSelector: 'h1',
    };
    const created = await server.inject({
      method: 'PUT',
      url: '/api/v1/parser-rules/custom-lesson',
      payload: { rule, expectedVersion: 0 },
    });
    expect(created.statusCode).toBe(200);
    const changed = await server.inject({
      method: 'PUT',
      url: '/api/v1/parser-rules/custom-lesson',
      payload: { rule: { ...rule, contentSelector: 'article' }, expectedVersion: 1 },
    });
    expect(changed.json().data.rule.version).toBe(2);
    expect(
      (
        await server.inject({
          method: 'PUT',
          url: '/api/v1/parser-rules/custom-lesson',
          payload: { rule, expectedVersion: 1 },
        })
      ).statusCode,
    ).toBe(409);
    await server.inject({
      method: 'PATCH',
      url: '/api/v1/parser-rules/custom-lesson',
      payload: { enabled: false },
    });
    expect(
      (await server.inject('/api/v1/parser-rules'))
        .json()
        .data.find((entry: { rule: { id: string } }) => entry.rule.id === rule.id).enabled,
    ).toBe(false);
    const bundle = (await server.inject('/api/v1/parser-rules/export')).json().data;
    await server.inject({ method: 'DELETE', url: '/api/v1/parser-rules/custom-lesson' });
    expect(
      (await server.inject({ method: 'POST', url: '/api/v1/parser-rules/import', payload: bundle }))
        .statusCode,
    ).toBe(200);
    const queued = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/url',
      payload: { url: 'https://www.youtube.com/watch?v=fixture', kind: 'video', language: 'en' },
    });
    expect(queued.statusCode).toBe(202);
    expect(built.runtime.jobs.get(queued.json().data.jobId)?.type).toBe('url_import');
    expect(
      (
        await server.inject({
          method: 'POST',
          url: '/api/v1/imports/preview',
          payload: { url: 'file:///etc/passwd' },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('stores OCR credentials separately and redacts signed upload capabilities from every job response', async () => {
    const server = built.server;
    const missing = await server.inject({
      method: 'POST',
      url: '/api/v1/imports/ocr',
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
    const configured = await server.inject({
      method: 'PUT',
      url: '/api/v1/settings/document-parser',
      payload: { baseURL: 'https://mineru.net/api/v4', model: 'vlm', apiKey: 'ocr-test-key' },
    });
    expect(configured.statusCode).toBe(200);
    expect(configured.json().data.documentParser).toMatchObject({
      configured: true,
      keyConfigured: true,
    });
    expect(configured.body).not.toContain('ocr-test-key');
    const job = built.runtime.jobs.enqueue('ocr_import', { url: 'https://example.com/source.pdf' });
    built.runtime.jobs.update(job.id, {
      checkpoints: {
        ocrTaskRef: {
          mode: 'upload',
          batchId: 'batch',
          uploadUrl: 'https://upload.example.com?secret=signed',
        },
      },
    });
    const detail = await server.inject('/api/v1/jobs/' + job.id);
    expect(detail.body).not.toContain('secret=signed');
    expect((await server.inject('/api/v1/jobs')).body).not.toContain('secret=signed');
    expect(built.runtime.jobs.get(job.id)?.checkpoints.ocrTaskRef).toHaveProperty('uploadUrl');
  });

  it('projects safe diagnostics for legacy failed jobs in list, detail, events and history', async () => {
    const { server, runtime } = built;
    await server.inject({
      method: 'PUT',
      url: '/api/v1/settings/document-parser',
      payload: { baseURL: 'https://mineru.net/api/v4', model: 'vlm', apiKey: 'old-fixture-key' },
    });
    const job = runtime.jobs.enqueue('url_import', { url: 'https://example.com/audio.mp3' });
    const run = runtime.jobs.claim()!;
    const at = new Date().toISOString();
    const stderr = 'curl https://user:private-fixture@host.test/signed-file?junk=secret-fixture';
    runtime.jobs.updateProgress(
      job.id,
      {
        progress: {
          runId: run.runId!,
          startedAt: at,
          updatedAt: at,
          currentStepKey: 'download',
          steps: [
            {
              key: 'download',
              label: 'Download audio',
              status: 'failed',
              detail: stderr,
              startedAt: at,
              updatedAt: at,
            },
          ],
        },
      },
      run.runId!,
    );
    runtime.jobs.update(
      job.id,
      {
        status: 'failed',
        stage: '处理失败',
        error: 'Download failed old-fixture-key\nAnother safe detail',
      },
      run.runId!,
    );

    const listed = await server.inject('/api/v1/jobs');
    const detail = await server.inject('/api/v1/jobs/' + job.id);
    const summary = await server.inject('/api/v1/jobs/' + job.id + '?view=summary');
    for (const response of [listed, detail, summary]) {
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toMatch(
        /old-fixture-key|private-fixture|secret-fixture|signed-file/,
      );
    }
    const failure = {
      code: 'task_failed',
      stage: 'Download audio',
      message: 'Download failed [redacted]\nAnother safe detail',
      stderr: 'curl https://host.test/[redacted]',
    };
    expect(detail.json().data.failure).toMatchObject(failure);
    expect(detail.json().data.history[0].failure).toMatchObject(failure);
    expect(summary.json().data.error).toBe('Download failed [redacted]');
    expect(summary.json().data).not.toHaveProperty('failure');
  });

  it('clears completed jobs and preserves queued, failed and internal tasks', async () => {
    const { server, runtime } = built;
    const finished = runtime.jobs.enqueue('url_import', {});
    const failed = runtime.jobs.enqueue('url_import', {});
    const queued = runtime.jobs.enqueue('url_import', {});
    const internal = runtime.jobs.enqueue('derived_rebuild', {});
    runtime.jobs.update(finished.id, { status: 'succeeded' });
    runtime.jobs.update(failed.id, { status: 'failed', error: 'Example failure' });
    runtime.jobs.update(internal.id, { status: 'succeeded' });
    const response = await server.inject({ method: 'DELETE', url: '/api/v1/jobs/completed' });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ deleted: 1 });
    expect(runtime.jobs.get(finished.id)).toBeUndefined();
    for (const task of [failed, queued, internal]) expect(runtime.jobs.get(task.id)).toBeDefined();
  });

  it('keeps prohibited but well-formed parser rule edits as actionable input failures', async () => {
    const rule = builtinParserRules[0];
    const response = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/parser-rules/' + rule.id,
      payload: { rule, expectedVersion: rule.version },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_error');
    expect(response.json().error.message).toContain('内置规则不能直接编辑');
  });

  it('keeps OCR batch caches out of job responses but shows documented evidence', async () => {
    const server = built.server;
    const job = built.runtime.jobs.enqueue('url_import', { url: 'https://example.com/a.mp3' });
    const claimed = built.runtime.jobs.claim();
    if (!claimed?.runId) throw new Error('expected the queued job to be claimed');
    built.runtime.jobs.update(
      job.id,
      { status: 'succeeded', output: { result: 'private output content' } },
      claimed.runId,
    );
    built.runtime.jobs.setCheckpoints(job.id, {
      'ocr-frames-engine-video-0': [{ text: 'cached frame' }],
      ocrRetries: [{ offset: 0, retry: 1 }],
      externalPending: false,
    });
    const cancelJob = built.runtime.jobs.enqueue('url_import', {
      url: 'https://example.com/cancel.mp3',
    });
    built.runtime.jobs.setCheckpoints(cancelJob.id, {
      'ocr-frames-engine-video-0': [{ text: 'cached frame' }],
      ocrRetries: [{ offset: 0, retry: 1 }],
      externalPending: false,
    });

    const detail = await server.inject('/api/v1/jobs/' + job.id);
    const selectedSummary = await server.inject(`/api/v1/jobs/${job.id}?view=summary`);
    const listed = await server.inject('/api/v1/jobs');
    const cancelled = await server.inject({
      method: 'POST',
      url: '/api/v1/jobs/' + cancelJob.id + '/cancel',
    });
    const listData = listed.json().data as Array<Record<string, unknown>>;
    const summary = listData.find((entry) => entry.id === job.id);
    expect(summary).toBeDefined();
    expect(summary).toMatchObject({
      checkpointSummary: { externalPending: false, retryCount: 1 },
      outputSummary: { shape: 'object' },
      historyCount: 1,
    });
    for (const field of ['input', 'output', 'checkpoints', 'history', 'events']) {
      expect(summary).not.toHaveProperty(field);
    }
    expect(JSON.stringify(summary)).not.toContain('private output content');
    expect(selectedSummary.json().data).toEqual(summary);

    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.output).toEqual({ result: 'private output content' });
    expect(detail.json().data.history).toHaveLength(1);
    expect(detail.json().data.checkpoints.ocrRetries).toEqual([{ offset: 0, retry: 1 }]);
    expect(detail.json().data.checkpoints.externalPending).toBe(false);
    expect(detail.json().data.checkpoints).not.toHaveProperty('ocr-frames-engine-video-0');

    const responses = [detail, listed, cancelled];
    for (const response of responses) {
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('cached frame');
    }
    expect(cancelled.json().data.checkpoints.ocrRetries).toEqual([{ offset: 0, retry: 1 }]);
    expect(cancelled.json().data.checkpoints.externalPending).toBe(false);
    expect(built.runtime.jobs.getCheckpoint(job.id, 'ocr-frames-engine-video-0')).toEqual([
      { text: 'cached frame' },
    ]);
  });

  it('organizes published units, creates a durable plan, resumes a session and completes it atomically', async () => {
    const { material, ex } = await seed(built.runtime);
    const server = built.server;
    const makeShelf = await server.inject({
      method: 'POST',
      url: '/api/v1/bookshelves',
      payload: { title: 'My listening book', kind: 'book' },
    });
    expect(makeShelf.statusCode).toBe(200);
    const shelf = makeShelf.json().data.shelf;
    const added = await server.inject({
      method: 'POST',
      url: `/api/v1/bookshelves/${shelf.id}/entries`,
      payload: {
        expectedVersion: shelf.version,
        title: 'First unit',
        kind: 'unit',
        materialRevisionId: material.revision!.id,
        exerciseVersionId: ex.exerciseVersion.id,
      },
    });
    expect(added.statusCode).toBe(200);
    const entry = added.json().data.entries[0];
    const generated = await server.inject({
      method: 'GET',
      url: '/api/v1/daily-plan/today',
    });
    expect(generated.statusCode).toBe(200);
    const plan = generated.json().data;
    expect(plan.tasks).toHaveLength(1);
    expect(plan.tasks[0].status).toBe('pending');
    expect(
      (await server.inject({ method: 'POST', url: '/api/v1/daily-plan/today', payload: {} })).json()
        .data.id,
    ).toBe(plan.id);
    const url = `/api/v1/bookshelves/${shelf.id}/entries/${entry.id}/start`;
    const first = (await server.inject({ method: 'POST', url })).json().data;
    const second = (await server.inject({ method: 'POST', url })).json().data;
    expect(second.session.id).toBe(first.session.id);
    expect((await server.inject('/api/v1/daily-plan/today')).json().data.tasks[0].status).toBe(
      'in_progress',
    );
    const submit = await server.inject({
      method: 'POST',
      url: `/api/v1/sessions/${first.session.id}/submit`,
      payload: {
        expectedVersion: first.session.version,
        submissionId: 'whole-unit-test',
        answersByBlank: {},
      },
    });
    expect(submit.statusCode).toBe(200);
    expect(submit.json().data.session.status).toBe('completed');
    expect((await server.inject('/api/v1/daily-plan/today')).json().data.tasks[0].status).toBe(
      'completed',
    );
    const errors = built.runtime.store.readFullSnapshot().errorObservations;
    expect(errors).toHaveLength(2);
    const cardId = built.runtime.store.readFullSnapshot().reviewCards[1].id;
    const cards = (await server.inject('/api/v1/reviews/due?limit=1&cards=' + cardId)).json().data;
    expect(cards).toHaveLength(1);
    expect(cards[0].card.id).toBe(cardId);
    expect(cards[0].targetBlank.wordCount).toBe(1);
    expect(cards[0].targetBlank).not.toHaveProperty('answer');
    const settings = await server.inject({
      method: 'PATCH',
      url: '/api/v1/daily-plan/settings',
      payload: { expectedVersion: 0, dailyReviewCount: 1, dailyDictationCount: 0 },
    });
    expect(settings.json().data).toMatchObject({ workloadPreset: 'custom', dailyReviewCount: 1 });
    const rebalanced = (await server.inject('/api/v1/daily-plan/today')).json().data;
    expect(rebalanced.tasks).toMatchObject([
      { id: plan.tasks[0].id, kind: 'study', status: 'completed' },
      { kind: 'review', status: 'pending', shelfId: shelf.id, entryId: entry.id },
    ]);
    expect(
      (
        await server.inject({
          method: 'PATCH',
          url: '/api/v1/daily-plan/settings',
          payload: {
            expectedVersion: 0,
            dailyMinutes: 0,
            shelfIds: [],
            includeReviews: true,
          },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('shares one automatically generated plan and resumes a standalone task across requests', async () => {
    const { ex } = await seed(built.runtime);
    const { server } = built;
    const url = '/api/v1/daily-plan/today';
    const [first, second] = await Promise.all([server.inject(url), server.inject(url)]);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    const initial = first.json().data;
    expect(second.json().data).toEqual(initial);
    expect(initial.tasks).toMatchObject([
      { kind: 'study', exerciseVersionId: ex.exerciseVersion.id, shelfId: null, status: 'pending' },
    ]);
    const start = { method: 'POST' as const, url: `${url}/tasks/${initial.tasks[0].id}/start` };
    const [one, two] = await Promise.all([server.inject(start), server.inject(start)]);
    expect(one.statusCode).toBe(200);
    expect(two.statusCode).toBe(200);
    expect(two.json().data.session.id).toBe(one.json().data.session.id);
    const updated = await server.inject({
      method: 'PATCH',
      url: '/api/v1/daily-plan/settings',
      payload: {
        expectedVersion: 0,
        workloadPreset: 'custom',
        dailyDictationCount: 0,
        dailyReviewCount: 0,
      },
    });
    expect(updated.statusCode).toBe(200);
    expect((await server.inject(url)).json().data.tasks).toMatchObject([
      { id: initial.tasks[0].id, status: 'in_progress', sessionId: one.json().data.session.id },
    ]);
    expect(built.runtime.store.readFullSnapshot().library?.plans).toHaveLength(1);
  });

  it('pauses automatic plan generation during data restore', async () => {
    built.runtime.store.put('maintenance', 'active', { processId: process.pid });
    const response = await built.server.inject('/api/v1/daily-plan/today');
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('maintenance');
    expect(built.runtime.store.readFullSnapshot().library?.plans).toEqual([]);
  });

  it('fills a legacy minute-only plan with eligible standalone reviews and dictations', async () => {
    const { ex } = await seed(built.runtime);
    const { server } = built;
    const study = built.runtime.app.startSession(ex.exerciseVersion.id);
    const submit = await server.inject({
      method: 'POST',
      url: `/api/v1/sessions/${study.session.id}/submit`,
      payload: {
        expectedVersion: study.session.version,
        submissionId: 'legacy-plan-review-seed',
        answersByBlank: {},
      },
    });
    expect(submit.statusCode).toBe(200);
    for (let index = 0; index < 4; index += 1) await seed(built.runtime);

    const settings = await server.inject({
      method: 'PATCH',
      url: '/api/v1/daily-plan/settings',
      payload: { expectedVersion: 0, dailyMinutes: 5, includeReviews: true, shelfIds: [] },
    });
    expect(settings.statusCode).toBe(200);
    const response = await server.inject('/api/v1/daily-plan/today');
    expect(response.statusCode).toBe(200);
    const plan = response.json().data;
    expect(plan.estimatedMinutes).toBe(5);
    expect(
      plan.tasks.map((task: { kind: string; shelfId: string | null }) => [task.kind, task.shelfId]),
    ).toEqual([
      ['review', null],
      ['review', null],
      ['study', null],
      ['study', null],
      ['study', null],
    ]);
  });

  it('queues acoustic alignment without ASR credentials and protects draft versions', async () => {
    const { material, ex } = await seed(built.runtime);
    const draft = built.runtime.app.forkExerciseDraft(ex.exerciseVersion.id);
    const url = '/api/v1/materials/' + material.material.id + '/align';
    const payload = {
      materialRevisionId: material.revision!.id,
      exerciseVersionId: draft.exerciseVersion.id,
      exerciseExpectedVersion: draft.exerciseVersion.version,
    };
    const stale = await built.server.inject({
      method: 'POST',
      url,
      payload: { ...payload, exerciseExpectedVersion: 99 },
    });
    expect(stale.statusCode).toBe(409);
    const published = await built.server.inject({
      method: 'POST',
      url,
      payload: {
        ...payload,
        exerciseVersionId: ex.exerciseVersion.id,
        exerciseExpectedVersion: built.runtime.store
          .readFullSnapshot()
          .exerciseVersions.find((v) => v.id === ex.exerciseVersion.id)!.version,
      },
    });
    expect(published.statusCode).toBe(400);
    expect(built.runtime.store.list('jobs')).toHaveLength(0);
    const queued = await built.server.inject({ method: 'POST', url, payload });
    expect(queued.statusCode).toBe(202);
    expect(built.runtime.jobs.get(queued.json().data.jobId)!.input).toMatchObject({
      ...payload,
      transcribe: false,
    });
  });
  it('loads revision processing options and snapshots validated settings into processing tasks', async () => {
    const { material } = await seed(built.runtime);
    const options = {
      splitOnCommas: false,
      maxSentenceWords: 12,
      audio: {
        enabled: true,
        minSilenceMs: 5000,
        noiseDb: -45,
        paddingMs: 250,
        defaultAction: 'keep' as const,
      },
    };
    saveMaterialProcessingOptions(built.runtime, material.revision!.id, options);

    const loaded = await built.server.inject(
      `/api/v1/materials/${material.material.id}/processing-options?revision=${material.revision!.id}`,
    );
    expect(loaded.statusCode).toBe(200);
    expect(loaded.json().data).toEqual(options);
    const wrongRevision = await built.server.inject(
      `/api/v1/materials/${material.material.id}/processing-options?revision=unknown`,
    );
    expect(wrongRevision.statusCode).toBe(404);

    const url = `/api/v1/materials/${material.material.id}/process`;
    const invalid = await built.server.inject({
      method: 'POST',
      url,
      payload: { processingOptions: { splitOnCommas: true, maxSentenceWords: 201 } },
    });
    expect(invalid.statusCode).toBe(400);
    const queued = await built.server.inject({
      method: 'POST',
      url,
      payload: { processingOptions: { splitOnCommas: true, maxSentenceWords: 8 } },
    });
    expect(queued.statusCode).toBe(202);
    expect(built.runtime.jobs.get(queued.json().data.jobId)?.input.processingOptions).toEqual({
      ...options,
      splitOnCommas: true,
      maxSentenceWords: 8,
    });
    expect(readMaterialProcessingOptions(built.runtime, material.revision!.id)).toEqual(options);
  });
  it('builds review playback cues from the exercise revision processing options', async () => {
    const text = 'We brought several friendly dogs, and cats because they are kind.';
    const { material, seg, ex } = await seed(built.runtime, text);
    saveMaterialProcessingOptions(built.runtime, material.revision!.id, {
      splitOnCommas: true,
      maxSentenceWords: 3,
    });
    const session = built.runtime.app.startSession(ex.exerciseVersion.id);
    built.runtime.app.submitAttempt({
      sessionId: session.session.id,
      segmentId: seg.id,
      submissionId: 'wrong-for-revision-cues',
      answersByBlank: {},
    });

    const due = await built.server.inject('/api/v1/reviews/due');
    expect(due.statusCode).toBe(200);
    expect(due.json().data).toHaveLength(2);
    expect(due.json().data[0].cues).toHaveLength(2);
  });
  it('loads the revision referenced by an existing exercise after a new ASR revision is created', async () => {
    const { material } = await seed(built.runtime);
    const text = 'A new transcript is waiting for review.';
    const newer = built.runtime.app.createRevision(material.material.id, {
      correctedText: text,
      transcriptKind: 'transcription',
      status: 'needs_review',
      segments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: null,
          timeEndMs: null,
          alignmentStatus: 'unmatched',
        },
      ],
    });
    const url = '/api/v1/materials/' + material.material.id;
    expect((await built.server.inject(url)).json().data.revision.id).toBe(newer.id);
    const old = await built.server.inject(url + '?revisionId=' + material.revision!.id);
    expect(old.statusCode).toBe(200);
    expect(old.json().data.revision.id).toBe(material.revision!.id);
    expect(old.json().data.segments.map((s: { id: string }) => s.id)).toEqual(
      material.segments.map((s) => s.id),
    );
    expect((await built.server.inject(url + '?revisionId=missing')).statusCode).toBe(404);
  });
  it('does not expose provider settings and rejects obsolete writes and tests', async () => {
    const settings = await built.server.inject('/api/v1/settings');
    expect(settings.statusCode).toBe(200);
    expect(Object.keys(settings.json().data).sort()).toEqual(['preferences', 'runtime']);
    for (const providers of [{}, null, false, { text: { apiKey: 'obsolete-test-key' } }]) {
      const response = await built.server.inject({
        method: 'PATCH',
        url: '/api/v1/settings',
        payload: { providers },
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain('obsolete-test-key');
    }
    for (const kind of ['text', 'speech']) {
      const response = await built.server.inject({
        method: 'POST',
        url: `/api/v1/providers/${kind}/test`,
        payload: {},
      });
      expect(response.statusCode).toBe(404);
    }
  });
  it('accepts local automatic generation and rejects invalid generation requests before enqueueing', async () => {
    const { material } = await seed(built.runtime);
    const url = `/api/v1/materials/${material.material.id}/generate`;
    for (const payload of [
      { mode: 'manual' },
      { ratio: 0.99 },
      { useAI: true },
      { materialRevisionId: 'missing-revision' },
      { processingOptions: { splitOnCommas: true, maxSentenceWords: 12 } },
      { selector: 'other' },
      { difficulty: 'expert' },
    ]) {
      const response = await built.server.inject({ method: 'POST', url, payload });
      expect(response.statusCode).toBe(400);
    }
    expect(built.runtime.store.list('jobs')).toHaveLength(0);
    const incompatible = await built.server.inject({
      method: 'POST',
      url,
      payload: { useAI: true, selector: 'evidence' },
    });
    expect(incompatible.statusCode).toBe(400);
    expect(incompatible.json().error.message).toContain('AI 挖空暂不支持按音频证据选择');
    expect(built.runtime.store.list('jobs')).toHaveLength(0);
    const evidence = await built.server.inject({
      method: 'POST',
      url,
      payload: { selector: 'evidence', difficulty: 'hard' },
    });
    expect(evidence.statusCode).toBe(202);
    expect(built.runtime.jobs.get(evidence.json().data.jobId)?.input).toMatchObject({
      selector: 'evidence',
      difficulty: 'hard',
    });
    const automatic = await built.server.inject({
      method: 'POST',
      url,
      payload: { selector: 'evidence' },
    });
    expect(automatic.statusCode).toBe(202);
    expect(built.runtime.jobs.get(automatic.json().data.jobId)?.input).toMatchObject({
      selector: 'evidence',
      difficulty: 'auto',
    });
    const response = await built.server.inject({ method: 'POST', url, payload: {} });
    expect(response.statusCode).toBe(202);
    const job = built.runtime.jobs.get(response.json().data.jobId)!;
    expect(job.input).toMatchObject({
      ratio: 0.2,
      mode: 'comprehensive',
      useAI: false,
      selector: 'rules',
      difficulty: 'auto',
      transcribe: false,
    });
  });
  it('blocks new cloze generation and exercise drafts until audio timing is ready', async () => {
    const text = 'A complete sentence.';
    const material = built.runtime.app.createMaterial({
      title: 'Unaligned fixture',
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: null,
          timeEndMs: null,
          alignmentStatus: 'unmatched',
        },
      ],
    });
    const revisionId = material.revision!.id;
    const segmentId = material.segments[0].id;

    const generation = await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${material.material.id}/generate`,
      payload: { materialRevisionId: revisionId },
    });
    expect(generation.statusCode).toBe(400);
    expect(generation.json().error.message).toContain('请先添加有效音频');
    expect(built.runtime.store.list('jobs')).toHaveLength(0);

    const draft = await built.server.inject({
      method: 'POST',
      url: '/api/v1/exercises',
      payload: {
        materialId: material.material.id,
        materialRevisionId: revisionId,
        segmentIds: [segmentId],
        blanks: [{ segmentId, startOffset: 0, endOffset: 1 }],
      },
    });
    expect(draft.statusCode).toBe(400);
    expect(draft.json().error.message).toContain('请先添加有效音频');

    const alignment = await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${material.material.id}/align`,
      payload: { materialRevisionId: revisionId },
    });
    expect(alignment.statusCode).toBe(202);
    expect(built.runtime.jobs.get(alignment.json().data.jobId)?.type).toBe('align');
  });
  it('round-trips pending skips and preserves skipped and empty outcomes after correction', async () => {
    const { ex, seg } = await seed(built.runtime);
    const session = built.runtime.app.startSession(ex.exerciseVersion.id);
    const url = `/api/v1/sessions/${session.session.id}`;
    const [skipped, empty] = ex.blanks;
    expect((await built.server.inject(url)).json().data.draft.skippedBlankIds).toBeUndefined();
    const saveDraft = (
      expectedVersion: number,
      answersByBlank: Record<string, string>,
      skippedBlankIds?: string[],
    ) =>
      built.server.inject({
        method: 'PATCH',
        url: url + '/draft',
        payload: {
          expectedVersion,
          answersByBlank,
          skippedBlankIds,
          currentSegmentId: seg.id,
          audioPositionMs: 700,
        },
      });
    const marked = await saveDraft(session.draft.version, { [empty.id]: 'because' }, [
      skipped.id,
      empty.id,
      skipped.id,
      'other-exercise-blank',
    ]);
    expect(marked.statusCode).toBe(200);
    expect(marked.json().data.skippedBlankIds).toEqual([skipped.id]);
    const fromLegacyClient = await saveDraft(marked.json().data.version, {});
    expect(fromLegacyClient.json().data.skippedBlankIds).toEqual([skipped.id]);
    const cleared = await saveDraft(fromLegacyClient.json().data.version, {}, []);
    expect(cleared.json().data.skippedBlankIds).toEqual([]);
    await saveDraft(cleared.json().data.version, {}, [skipped.id]);
    const resumed = (await built.server.inject(url)).json().data;
    expect(resumed.draft.skippedBlankIds).toEqual([skipped.id]);
    expect(resumed.attempts).toEqual([]);

    const submitted = await built.server.inject({
      method: 'POST',
      url: url + '/submit',
      payload: {
        expectedVersion: resumed.session.version,
        submissionId: 'skip-empty-unit',
        answersByBlank: { [empty.id]: '' },
        skippedBlankIds: resumed.draft.skippedBlankIds,
      },
    });
    expect(submitted.statusCode).toBe(200);
    const attempt = submitted.json().data.attempts[0];
    expect(submitted.json().data.draft.skippedBlankIds).toEqual([]);
    expect(attempt).toMatchObject({
      skippedBlankIds: [skipped.id],
      submittedBlankCount: 2,
      wrongBlankCount: 2,
      outcomes: [
        { blankId: skipped.id, state: 'skipped', answer: '', isCorrect: false },
        { blankId: empty.id, state: 'empty', answer: '', isCorrect: false },
      ],
    });
    const corrected = await built.server.inject({
      method: 'POST',
      url: `/api/v1/attempts/${attempt.id}/corrections`,
      payload: {
        submissionId: 'skip-empty-correction',
        answersByBlank: { [skipped.id]: 'dogs', [empty.id]: 'because' },
      },
    });
    expect(corrected.statusCode).toBe(200);
    const after = (await built.server.inject(url)).json().data;
    expect(after.attempts).toEqual([attempt]);
    expect(after.corrections).toHaveLength(1);
    expect(
      built.runtime.app
        .getErrors({ learnerId: 'local', attemptId: attempt.id })
        .map(({ observation }) => observation.responseState)
        .sort(),
    ).toEqual(['empty', 'skipped']);
  });
  it('runs hint-free dictation, idempotent grading, historical analysis and review', async () => {
    const { material, seg, ex } = await seed(built.runtime);
    const response = await built.server.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { exerciseVersionId: ex.exerciseVersion.id },
    });
    expect(response.statusCode).toBe(200);
    const session = response.json().data;
    expect(session.mediaId).toBe(material.material.mediaId);
    expect(session.segments[0].clozeText).not.toContain('dogs');
    expect(JSON.stringify(session.blanks)).not.toContain('because');
    const submission = {
      segmentId: seg.id,
      submissionId: 'submission-1',
      answersByBlank: { [ex.blanks[0].id]: 'dog', [ex.blanks[1].id]: 'becuase' },
    };
    const result = await built.server.inject({
      method: 'POST',
      url: `/api/v1/sessions/${session.session.id}/attempts`,
      payload: submission,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json().data.attempt.wrongBlankCount).toBe(2);
    const replay = await built.server.inject({
      method: 'POST',
      url: `/api/v1/sessions/${session.session.id}/attempts`,
      payload: submission,
    });
    expect(replay.json().data.idempotentReplay).toBe(true);
    const changed = await built.server.inject({
      method: 'POST',
      url: `/api/v1/sessions/${session.session.id}/attempts`,
      payload: { ...submission, answersByBlank: {} },
    });
    expect(changed.statusCode).toBe(409);
    const errors = (await built.server.inject('/api/v1/errors')).json().data;
    expect(errors).toHaveLength(2);
    expect(errors[0].analysis.causeLabels).toEqual([]);
    const due = (await built.server.inject('/api/v1/reviews/due')).json().data;
    expect(due).toHaveLength(2);
    expect(due[0].mediaId).toBe('fixture-media');
    const review = await built.server.inject({
      method: 'POST',
      url: `/api/v1/reviews/${due[0].card.id}/attempts`,
      payload: { expectedCardVersion: due[0].card.version, submissionId: 'review-one', answer: '' },
    });
    expect(review.statusCode).toBe(200);
    const reviewed = review.json().data.reviewAttempt;
    const graded = await built.server.inject({
      method: 'POST',
      url: `/api/v1/reviews/${due[0].card.id}/grade`,
      payload: {
        reviewAttemptId: reviewed.id,
        expectedCardVersion: due[0].card.version,
        submissionId: 'grade-one',
        rating: 'again',
      },
    });
    expect(graded.statusCode).toBe(200);
    expect(graded.json().data.dueAt).toBeTruthy();
    const favorite = await built.server.inject({
      method: 'POST',
      url: '/api/v1/learning-items',
      payload: {
        exerciseVersionId: ex.exerciseVersion.id,
        blankId: ex.blanks[0].id,
        favorite: true,
      },
    });
    expect(favorite.statusCode).toBe(200);
    const item = favorite.json().data;
    expect(item.favorite).toBe(true);
    expect(built.runtime.store.readFullSnapshot().reviewCards).toHaveLength(2);
    const paused = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/learning-items/' + item.id,
      payload: { expectedVersion: item.version, paused: true },
    });
    expect(paused.statusCode).toBe(200);
    expect(paused.json().data.paused).toBe(true);
    const stale = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/learning-items/' + item.id,
      payload: { expectedVersion: item.version, paused: false },
    });
    expect(stale.statusCode).toBe(409);
    const resumed = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/learning-items/' + item.id,
      payload: { expectedVersion: paused.json().data.version, paused: false },
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().data.paused).toBe(false);
  });
  it('serves audio ranges and rejects external page origins', async () => {
    await seed(built.runtime);
    const media = await built.server.inject({
      url: '/api/v1/media/fixture-media',
      headers: { range: 'bytes=0-43' },
    });
    expect(media.statusCode).toBe(206);
    expect(media.rawPayload.length).toBe(44);
    const rejected = await built.server.inject({
      url: '/api/v1/settings',
      headers: { origin: 'https://example.com' },
    });
    expect(rejected.statusCode).toBe(403);
  });
  it('serves a cached waveform so the browser streams instead of decoding the media', async () => {
    await seed(built.runtime);
    const first = await built.server.inject('/api/v1/media/fixture-media/waveform');
    expect(first.statusCode).toBe(200);
    const waveform = first.json().data;
    expect(waveform).toMatchObject({ version: 1, peaksPerSecond: 100, durationMs: 4000 });
    expect(waveform.peaks).toHaveLength(400);
    const again = await built.server.inject('/api/v1/media/fixture-media/waveform');
    expect(again.json().data).toEqual(waveform);
    expect((await built.server.inject('/api/v1/media/missing/waveform')).statusCode).toBe(404);
  });
  it('restores a complete backup without keys and keeps pre-restore snapshot', async () => {
    const { ex } = await seed(built.runtime);
    built.runtime.app.startSession(ex.exerciseVersion.id);
    await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: { providers: { text: { apiKey: 'test-secret-do-not-export', model: 'test' } } },
    });
    const backup = await built.runtime.backups.create();
    const downloaded = await built.server.inject(backup.downloadUrl);
    expect(downloaded.statusCode).toBe(200);
    const validated = await built.runtime.backups.validate(downloaded.rawPayload);
    built.runtime.app.createMaterial({ title: 'After snapshot' });
    const restored = await built.runtime.backups.apply(validated.id);
    expect(restored.restored).toBe(true);
    expect(built.runtime.store.readFullSnapshot().materials).toHaveLength(1);
    expect(built.runtime.store.readFullSnapshot().sessions).toHaveLength(1);
    expect(built.runtime.store.list('backups').length).toBeGreaterThan(0);
  });
  it('round-trips new cloze selection metadata and legacy blanks without it in logical backups', async () => {
    const { material, seg, ex } = await seed(built.runtime);
    const selection = {
      model: 'cloze-selection-v1',
      pMiss: 0.73,
      reasons: ['弱读', '你以前错过'],
      features: { reducedSpeech: 0.8, priorError: 0.6 },
    };
    const created = await built.server.inject({
      method: 'POST',
      url: '/api/v1/exercises',
      payload: {
        materialId: material.material.id,
        materialRevisionId: material.revision!.id,
        title: 'Evidence selection fixture',
        segmentIds: [seg.id],
        blanks: [{ segmentId: seg.id, startOffset: 0, endOffset: 1, selection }],
      },
    });
    expect(created.statusCode).toBe(200);
    const selectedBlank = created.json().data.blanks[0];
    expect(selectedBlank.selection).toEqual(selection);
    expect(ex.blanks[0]).not.toHaveProperty('selection');

    const backup = await built.runtime.backups.create();
    const downloaded = await built.server.inject(backup.downloadUrl);
    const validated = await built.runtime.backups.validate(downloaded.rawPayload);
    built.runtime.app.createMaterial({ title: 'After evidence backup' });
    await built.runtime.backups.apply(validated.id);

    const blanks = built.runtime.store.readFullSnapshot().blanks;
    expect(blanks.find((blank) => blank.id === selectedBlank.id)).toEqual(selectedBlank);
    expect(blanks.find((blank) => blank.id === ex.blanks[0]?.id)).toEqual(ex.blanks[0]);
    expect(blanks.find((blank) => blank.id === selectedBlank.id)?.selection).toEqual(selection);
    expect(blanks.find((blank) => blank.id === ex.blanks[0]?.id)).not.toHaveProperty('selection');
  });
  it('blocks restore while an earlier write request is still in flight', async () => {
    await seed(built.runtime);
    const backup = await built.runtime.backups.create();
    const { readFile } = await import('node:fs/promises');
    const restore = await built.runtime.backups.validate(
      await readFile(join(dir, 'backups', backup.filename)),
    );
    let release!: () => void;
    let entered!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    built.server.addHook('preHandler', async (req) => {
      if (req.method === 'PATCH' && req.url === '/api/v1/settings') {
        entered();
        await barrier;
      }
    });
    const saving = built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: { preferences: { playbackRate: 1.2 } },
    });
    // LightMyRequest starts dispatch when its promise is observed.
    const savingPromise = saving.then((response) => response);
    await started;
    try {
      const response = await built.server.inject({
        method: 'POST',
        url: `/api/v1/restores/${restore.id}/apply`,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.message).toContain('正在进行');
    } finally {
      release();
    }
    expect((await savingPromise).statusCode).toBe(200);
    const response = await built.server.inject({
      method: 'POST',
      url: `/api/v1/restores/${restore.id}/apply`,
    });
    expect(response.statusCode).toBe(200);
  });
  it('reloads added and revised source profiles without restarting the API', async () => {
    const source = {
      ...structuredClone(builtInSourceProfiles[0]),
      id: 'fixture_source',
      title: 'Configured fixture source',
    };
    const ruleFile = join(dir, 'source-rules.json');
    await writeFile(ruleFile, JSON.stringify({ schemaVersion: 1, profiles: [source] }));
    const first = await built.server.inject('/api/v1/sources');
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'fixture_source',
          title: 'Configured fixture source',
          ruleRevision: source.revision,
        }),
      ]),
    );
    const queued = await built.server.inject({
      method: 'POST',
      url: '/api/v1/sources/fixture_source/refresh',
    });
    expect(queued.statusCode).toBe(202);
    await writeFile(
      ruleFile,
      JSON.stringify({
        schemaVersion: 1,
        profiles: [{ ...source, title: 'Revised without rebuild', revision: source.revision + 1 }],
      }),
    );
    const second = await built.server.inject('/api/v1/sources');
    expect(second.json().data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'fixture_source',
          title: 'Revised without rebuild',
          ruleRevision: source.revision + 1,
        }),
      ]),
    );
    await writeFile(ruleFile, '{malformed');
    const invalid = await built.server.inject('/api/v1/sources');
    // A broken local configuration file is a server failure, not invalid request input.
    expect(invalid.statusCode).toBe(500);
    expect(invalid.json().error.code).toBe('internal_error');
    expect(invalid.json().error.message).toContain('服务处理失败');
    expect(invalid.json().error.errorId).toBeTruthy();
    expect(invalid.body).not.toContain(ruleFile);
    expect(invalid.body).not.toContain('Expected property');
    expect((await built.server.inject('/api/v1/health')).statusCode).toBe(200);
  });
});

it('routes import rules and validates explicit selection before creating an import task', async () => {
  const { server, runtime } = built;
  const list = await server.inject('/api/v1/imports/channels');
  expect(list.statusCode).toBe(200);
  expect(list.json().data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'bilibili' }),
      expect.objectContaining({ id: 'youtube' }),
    ]),
  );
  const detect = await server.inject({
    method: 'POST',
    url: '/api/v1/imports/detect',
    payload: { url: 'av1234' },
  });
  expect(detect.json().data).toMatchObject({
    channel: 'bilibili',
    kind: 'video',
    ruleId: 'bilibili',
    url: 'https://www.bilibili.com/video/av1234',
  });
  const created = await server.inject({
    method: 'POST',
    url: '/api/v1/import-rules',
    payload: {
      name: 'Maritime link preset',
      match: { channel: 'youtube' },
      options: {
        language: {
          sourceLanguage: 'en',
          translationLanguage: 'zh',
          bilingualHandling: 'separate',
        },
        parsingOptions: { preserveTimestamps: false },
      },
    },
  });
  expect(created.statusCode).toBe(200);
  const rule = created.json().data;
  expect((await server.inject('/api/v1/import-rules?q=maritime')).json().data).toEqual([rule]);
  const submit = () =>
    server.inject({
      method: 'POST',
      url: '/api/v1/imports/url',
      payload: { url: 'https://youtu.be/oHg5SJYRHA0', importRuleId: rule.id },
    });
  const queued = await submit();
  expect(queued.statusCode).toBe(202);
  expect(runtime.jobs.get(queued.json().data.jobId)?.input.importRuleId).toBe(rule.id);
  const disabled = await server.inject({
    method: 'PATCH',
    url: '/api/v1/import-rules/' + rule.id,
    payload: { enabled: false },
  });
  expect(disabled.json().data.enabled).toBe(false);
  expect((await submit()).statusCode).toBe(400);
});

it('returns import dependency metadata without a component download', async () => {
  vi.stubEnv('LISTENING_EXTENSIONS_DIR', join(dir, 'Extensions'));
  vi.stubEnv('LISTENING_CACHE_DIR', join(dir, 'Cache'));
  vi.stubEnv('LISTENING_YT_DLP', '');
  const response = await built.server.inject('/api/v1/components/capabilities');
  expect(response.statusCode).toBe(200);
  expect(response.json().data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'video-import',
        dependencies: expect.arrayContaining([
          expect.objectContaining({ id: 'yt-dlp', componentId: 'yt-dlp' }),
          expect.objectContaining({ id: 'ffmpeg', componentId: 'ffmpeg' }),
        ]),
      }),
      expect.objectContaining({ id: 'document-extraction', status: 'ready' }),
      expect.objectContaining({ id: 'document-ocr', status: 'configuration_required' }),
    ]),
  );
});
