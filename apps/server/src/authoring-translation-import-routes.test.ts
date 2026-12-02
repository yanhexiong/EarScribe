import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';

let built: Awaited<ReturnType<typeof buildServerForTest>> | undefined;
let dataDir: string | undefined;

afterEach(async () => {
  await built?.server.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  built = undefined;
  dataDir = undefined;
});

async function setup(sourceUrl: string | null) {
  dataDir = await mkdtemp(join(tmpdir(), 'translation-import-routes-'));
  built = await buildServerForTest({ dataDir, serveWeb: false });
  const { material } = built.runtime.app.createMaterial({
    title: 'Fixture',
    durationMs: 1000,
    sourceUrl,
  });
  const revision = built.runtime.app.createRevision(material.id, {
    correctedText: 'Yeah.',
    transcriptKind: 'provided',
    status: 'needs_review',
    segments: [
      {
        text: 'Yeah.',
        textStartOffset: 0,
        textEndOffset: 5,
        timeStartMs: 0,
        timeEndMs: 1000,
        alignmentStatus: 'needs_review',
      },
    ],
  });
  return { materialId: material.id, revisionId: revision.id };
}

it('enqueues translation import with a server-captured revision snapshot', async () => {
  const { revisionId } = await setup(null);
  const response = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/revisions/${revisionId}/translations/import`,
    payload: {
      source: {
        kind: 'subtitle_file',
        fileName: 'zh.srt',
        text: '1\n00:00:00,000 --> 00:00:01,000\n对。',
      },
    },
  });

  expect(response.statusCode).toBe(202);
  const jobId = response.json().data.jobId as string;
  expect(jobId).toEqual(expect.any(String));
  const task = built!.runtime.jobs.get(jobId)!;
  expect(task.input).toMatchObject({
    revisionId,
    source: { kind: 'subtitle_file', fileName: 'zh.srt' },
    overwrite: 'empty_only',
    expectedRevisionVersion: 1,
  });
  expect(task.input.expectedTranslationVersions).toEqual({
    [built!.runtime.store.read({ aggregate: 'revision', id: revisionId }).segments[0]!.id]: null,
  });
});

it('does not accept a client-provided concurrency snapshot', async () => {
  const { revisionId } = await setup(null);
  const response = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/revisions/${revisionId}/translations/import`,
    payload: {
      source: { kind: 'subtitle_file', fileName: 'zh.srt', text: 'zh' },
      expectedRevisionVersion: 999,
    },
  });

  expect(response.statusCode).toBe(400);
  expect(built!.runtime.jobs.listSummaries()).toHaveLength(0);
});

it('reports the source options without probing platform URLs', async () => {
  const { materialId } = await setup('https://www.bilibili.com/video/BV123');
  const response = await built!.server.inject({
    method: 'GET',
    url: `/api/v1/materials/${materialId}/translations/capabilities`,
  });

  expect(response.statusCode).toBe(200);
  expect(response.json().data).toMatchObject({
    subtitleFile: { available: true },
    captionTrack: {
      available: true,
      sourceUrl: 'https://www.bilibili.com/video/BV123',
      requiresProbe: true,
      reason: '请先检查平台字幕轨。',
    },
    ocr: { available: false, reason: '请先下载或上传视频画面。' },
  });
});
