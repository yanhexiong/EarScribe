import { createImportRule, listImportRules, runtimeRecordDecoders } from '@listening/runtime';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { JobRunner } from '../../worker/src/runner.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCioAAAAASUVORK5CYII=',
  'base64',
);
let dir: string;
let built: Awaited<ReturnType<typeof buildServerForTest>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-phase14c-collections-'));
  built = await buildServerForTest({ dataDir: dir, serveWeb: false });
});

afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});

async function multipart(fields: Record<string, string>, cover?: Buffer) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  if (cover)
    form.set('cover', new Blob([Uint8Array.from(cover)], { type: 'image/png' }), 'fixture.png');
  const request = new Request('http://localhost', { method: 'POST', body: form });
  return {
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  };
}

it('normalizes previous kinds and serves custom cover bytes after reopening and backup restore', async () => {
  const legacy = await built.server.inject({
    method: 'POST',
    url: '/api/v1/bookshelves',
    payload: { title: 'Legacy program', kind: 'program' },
  });
  const legacyId: string = legacy.json().data.shelf.id;
  built.runtime.store.runFullSnapshot((state) => {
    const legacyRow = state.library!.shelves.find((shelf) => shelf.id === legacyId)!;
    delete legacyRow.category;
    delete legacyRow.cover;
  });
  expect(built.runtime.library.getShelf(legacyId).shelf).toMatchObject({
    id: legacyId,
    category: 'podcast',
    cover: { mode: 'generated', style: 'auto' },
  });

  const uploaded = await built.server.inject({
    method: 'POST',
    url: '/api/v1/collections',
    ...(await multipart(
      { collection: JSON.stringify({ title: 'Creator collection', category: 'creator_video' }) },
      png,
    )),
  });
  expect(uploaded.statusCode).toBeLessThan(300);
  const result = uploaded.json().data.shelf;
  expect(result).toMatchObject({ category: 'creator_video', cover: { mode: 'custom' } });
  const asset = result.cover.mediaId as string;
  const stored = built.runtime.store.get('media', asset, runtimeRecordDecoders.media);
  expect(stored).toMatchObject({ size: png.length, mimeType: 'image/png' });

  const bogus = await built.server.inject({
    method: 'PATCH',
    url: '/api/v1/collections/' + result.id,
    ...(await multipart(
      { collection: JSON.stringify({ title: 'Rejected', expectedVersion: result.version }) },
      Buffer.from('<svg/>'),
    )),
  });
  expect(bogus.statusCode).toBe(400);
  expect(built.runtime.library.getShelf(result.id).shelf.title).toBe('Creator collection');
  expect(built.runtime.store.list('media')).toHaveLength(1);
  const rule = createImportRule(built.runtime, {
    name: 'Backup fixture',
    match: { channel: 'local' },
    options: { contentType: 'dialogue' },
  });

  const backup = await built.runtime.backups.create();
  const pending = await built.runtime.backups.validate(
    await readFile(join(dir, 'backups', backup.filename)),
  );
  await built.runtime.backups.apply(pending.id);
  await built.server.close();
  built = await buildServerForTest({ dataDir: dir, serveWeb: false });
  expect(listImportRules(built.runtime).find((item) => item.id === rule.id)).toEqual(rule);
  const restoredLegacy = await built.server.inject('/api/v1/collections/' + legacyId);
  expect(restoredLegacy.json().data.shelf).toMatchObject({
    id: legacyId,
    title: 'Legacy program',
    category: 'podcast',
    cover: { mode: 'generated', style: 'auto' },
  });

  const image = await built.server.inject({ method: 'GET', url: '/api/v1/media/' + asset });
  expect(image.headers['content-type']).toBe('image/png');
  expect(image.rawPayload).toEqual(png);
  const reset = await built.server.inject({
    method: 'PATCH',
    url: '/api/v1/collections/' + result.id,
    payload: {
      title: result.title,
      category: 'exam_course',
      cover: { mode: 'generated', style: 'blocks' },
      expectedVersion: result.version,
    },
  });
  expect(reset.json().data.shelf).toMatchObject({
    category: 'exam_course',
    cover: { mode: 'generated', style: 'blocks' },
  });
});

it('commits local imports with the chosen collection and pins the first published revision', async () => {
  const owner = built.runtime.library.createShelf({ title: 'Practice', category: 'corpus' }).shelf;
  const items: string[] = [];
  for (const [title, collectionId] of [
    ['Targeted', owner.id],
    ['Standalone', ''],
  ]) {
    const queued = await built.server.inject({
      method: 'POST',
      url: '/api/v1/imports/local',
      ...(await multipart({
        title,
        collectionId,
        format: 'srt',
        text: '1\n00:00:00,100 --> 00:00:01,000\nMeet me here.\n',
      })),
    });
    expect(queued.statusCode).toBe(202);
    await new JobRunner(built.runtime).runOnce();
    const job = built.runtime.jobs.get(queued.json().data.jobId)!;
    expect(job.status).toBe('needs_review');
    items.push((job.output as { materialId: string }).materialId);
  }
  expect(built.runtime.library.getShelf(owner.id).entries).toMatchObject([
    { materialId: items[0], materialRevisionId: null, availability: 'pending_publication' },
  ]);
  built.runtime.app.attachMaterialMedia(items[0], { mediaId: 'synthetic-media', durationMs: 1800 });
  const revision = built.runtime.app.getMaterialDetail(items[0]).revision!;
  built.runtime.app.publishRevision(revision.id, revision.version);
  expect(built.runtime.library.getShelf(owner.id).entries).toMatchObject([
    { materialId: items[0], materialRevisionId: revision.id, availability: 'needs_exercise' },
  ]);
  const segments = built.runtime.app.getMaterialDetail(items[0]).segments;
  const draft = built.runtime.app.createExerciseDraft({
    materialId: items[0],
    materialRevisionId: revision.id,
    title: 'Synthetic exercise',
    segmentIds: segments.map((segment) => segment.id),
    blanks: [{ segmentId: segments[0].id, startOffset: 0, endOffset: 4 }],
    mode: 'manual',
  });
  built.runtime.app.publishExerciseVersion(draft.exerciseVersion.id, draft.exerciseVersion.version);
  expect(built.runtime.library.getShelf(owner.id).entries).toMatchObject([
    {
      materialId: items[0],
      materialRevisionId: revision.id,
      exerciseVersionId: draft.exerciseVersion.id,
      availability: 'ready',
    },
  ]);
});

it('rejects removed collections atomically, and includes the nullable choice in link and source jobs', async () => {
  const { runtime } = built;
  const shelf = runtime.library.createShelf({ title: 'Audio', category: 'podcast' }).shelf;
  const link = await built.server.inject({
    method: 'POST',
    url: '/api/v1/imports/url',
    payload: { url: 'https://example.org/lesson.srt', kind: 'auto', collectionId: shelf.id },
  });
  expect(link.statusCode).toBe(202);
  expect(runtime.jobs.get(link.json().data.jobId)?.input.collectionId).toBe(shelf.id);
  const source = await built.server.inject({
    method: 'POST',
    url: '/api/v1/sources/elllo/import',
    payload: { sourceItemId: 'fixture', collectionId: null },
  });
  expect(source.statusCode).toBe(202);
  expect(runtime.jobs.get(source.json().data.jobId)?.input.collectionId).toBeNull();

  const queued = await built.server.inject({
    method: 'POST',
    url: '/api/v1/imports/local',
    ...(await multipart({
      title: 'Stale collection',
      text: 'Short lesson.',
      collectionId: shelf.id,
      autoStart: 'false',
    })),
  });
  expect(queued.statusCode).toBe(202);
  runtime.library.removeShelf(shelf.id, shelf.version);
  expect(() =>
    runtime.store.transaction(() => {
      const material = runtime.app.createMaterial({ title: 'Must roll back' }).material;
      runtime.library.attachImportedMaterial(shelf.id, material.id);
    }),
  ).toThrow();
  expect(runtime.store.readFullSnapshot().materials).toHaveLength(0);
});
