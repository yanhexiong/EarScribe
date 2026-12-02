import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { JobRunner } from '../../worker/src/runner.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServerForTest>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-exam-pack-api-'));
  built = await buildServerForTest({ dataDir: dir, serveWeb: false });
});
afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});

it('lists official source catalogs and queues a selected official listening sample', async () => {
  const sources = await built.server.inject('/api/v1/sources');
  expect(sources.statusCode).toBe(200);
  expect(sources.json().data.map((source: { id: string }) => source.id)).toEqual(
    expect.arrayContaining(['elllo', 'ielts_listening', 'toefl_listening']),
  );
  const refreshed = await built.server.inject({
    method: 'POST',
    url: '/api/v1/sources/toefl_listening/refresh',
  });
  expect(refreshed.statusCode).toBe(202);
  expect(built.runtime.jobs.get(refreshed.json().data.jobId)?.input).toMatchObject({
    sourceId: 'toefl_listening',
  });
  const imported = await built.server.inject({
    method: 'POST',
    url: '/api/v1/sources/ielts_listening/import',
    payload: { sourceItemId: 'note-completion' },
  });
  expect(imported.statusCode).toBe(202);
  expect(built.runtime.jobs.get(imported.json().data.jobId)?.input).toMatchObject({
    sourceId: 'ielts_listening',
    sourceItemId: 'note-completion',
  });
});

it('carries a user-selected exam folder path from multipart import into track metadata', async () => {
  const form = new FormData();
  form.set('document', new Blob(['The library closes at six.']), 'script.txt');
  form.set('examPackPath', 'Cambridge IELTS 19/Test 4/Section 2/script.txt');
  const request = new Request('http://localhost/import', { method: 'POST', body: form });
  const response = await built.server.inject({
    method: 'POST',
    url: '/api/v1/imports/local',
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  });
  expect(response.statusCode).toBe(202);
  await new JobRunner(built.runtime).runOnce();
  const task = built.runtime.jobs.get(response.json().data.jobId)!;
  expect(task.status).toBe('needs_review');
  expect(task.input).toMatchObject({
    importRuleId: 'cambridge',
    importOptions: { contentType: 'structured' },
  });
  const output = task.output as { materialId: string; examPack: object };
  expect(output.examPack).toEqual({
    exam: 'ielts',
    book: 19,
    test: 4,
    part: 2,
    style: 'social_monologue',
  });
  expect(built.runtime.app.getMaterialDetail(output.materialId).material).toMatchObject({
    series: 'Cambridge IELTS 19 · Test 4',
    chapter: 'Part 2',
  });
});
