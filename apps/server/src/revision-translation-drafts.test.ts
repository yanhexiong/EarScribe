import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import type { NewSegmentInput } from '@listening/contracts';

let built: Awaited<ReturnType<typeof buildServer>> | undefined;
let dir: string | undefined;
afterEach(async () => {
  await built?.server.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
function segment(text: string, translation?: string): NewSegmentInput {
  return { text, textStartOffset: 0, textEndOffset: text.length, translation };
}
async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'revision-draft-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
  const detail = built.runtime.app.createMaterial({
    title: 'Atomic translation drafts',
    initialText: 'We listen.',
    initialSegments: [segment('We listen.')],
  });
  const baseId = detail.revision!.id;
  const saved = await built.server.inject({
    method: 'PUT',
    url: `/api/v1/revisions/${baseId}/translations/${detail.segments[0]!.id}`,
    payload: { text: '我们听。', expectedVersion: null },
  });
  expect(saved.statusCode).toBe(200);
  return { materialId: detail.material.id, baseId };
}
async function translations(revisionId: string) {
  return (
    await built!.server.inject({
      method: 'GET',
      url: `/api/v1/revisions/${revisionId}/translations`,
    })
  ).json().data.items;
}
it('commits new sentence IDs and their explicit translation drafts together, preserving the source', async () => {
  const { materialId, baseId } = await setup();
  const response = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${materialId}/revisions`,
    payload: {
      correctedText: 'We hear birds.',
      segments: [segment('We hear birds.', '我们听见鸟叫。')],
    },
  });
  expect(response.statusCode).toBe(200);
  const revision = response.json().data;
  expect(await translations(revision.id)).toMatchObject([
    { text: '我们听见鸟叫。', source: 'user', revisionId: revision.id },
  ]);
  expect(await translations(baseId)).toMatchObject([{ text: '我们听。' }]);
});
it('keeps explicit split-sentence translations when an unsaved UUID never existed on the server', async () => {
  const { materialId } = await setup();
  const response = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${materialId}/revisions`,
    payload: {
      correctedText: 'We listen.\nWe learn.',
      segments: [
        segment('We listen.', '我们听。'),
        {
          ...segment('We learn.', '我们学习。'),
          textStartOffset: 11,
          textEndOffset: 20,
        },
      ],
    },
  });
  expect(response.statusCode).toBe(200);
  const items = await translations(response.json().data.id);
  expect(items.map((item: { text: string }) => item.text)).toEqual(['我们听。', '我们学习。']);
  expect(new Set(items.map((item: { segmentId: string }) => item.segmentId)).size).toBe(2);
});
it('distinguishes omitted drafts from explicit deletion when a revision is updated', async () => {
  const { materialId, baseId } = await setup();
  const initial = built!.runtime.app.getMaterialDetail(materialId);
  const keep = await built!.server.inject({
    method: 'PATCH',
    url: `/api/v1/revisions/${baseId}`,
    payload: {
      correctedText: 'We listen.',
      segments: [segment('We listen.')],
      expectedVersion: initial.revision!.version,
    },
  });
  expect(keep.statusCode).toBe(200);
  expect(await translations(baseId)).toMatchObject([{ text: '我们听。' }]);
  const remove = await built!.server.inject({
    method: 'PATCH',
    url: `/api/v1/revisions/${baseId}`,
    payload: {
      correctedText: 'We listen.',
      segments: [segment('We listen.', '')],
      expectedVersion: keep.json().data.version,
    },
  });
  expect(remove.statusCode).toBe(200);
  expect(await translations(baseId)).toEqual([]);
});
it('rejects invalid translation drafts before mutating the revision', async () => {
  const { materialId } = await setup();
  const before = built!.runtime.app.getMaterialDetail(materialId);
  const invalid = await built!.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${materialId}/revisions`,
    payload: { correctedText: 'New text.', segments: [segment('New text.', '中'.repeat(20001))] },
  });
  expect(invalid.statusCode).toBe(400);
  expect(invalid.json().error.message).toContain('译文');
  expect(built!.runtime.app.getMaterialDetail(materialId)).toEqual(before);
  expect(() =>
    built!.runtime.app.createRevision(materialId, {
      correctedText: 'New text.',
      transcriptKind: 'edited',
      segments: [segment('New text.', '中'.repeat(20001))],
    }),
  ).toThrow('20000');
  expect(built!.runtime.app.getMaterialDetail(materialId)).toEqual(before);
});

it('clears a pending translation only after a successful direct translation save', async () => {
  const { materialId } = await setup();
  const revision = built!.runtime.app.createRevision(materialId, {
    correctedText: 'We learn.',
    transcriptKind: 'edited',
    segments: [{ ...segment('We learn.'), translationNeedsReview: true }],
  });
  const pending = built!.runtime.app.getMaterialDetail(materialId).segments[0]!;
  const url = `/api/v1/revisions/${revision.id}/translations/${pending.id}`;
  const conflict = await built!.server.inject({
    method: 'PUT',
    url,
    payload: { text: '我们学习。', expectedVersion: 1 },
  });
  expect(conflict.statusCode).toBe(409);
  expect(built!.runtime.app.getMaterialDetail(materialId).segments[0]!.translationNeedsReview).toBe(
    true,
  );
  const saved = await built!.server.inject({
    method: 'PUT',
    url,
    payload: { text: '我们学习。', expectedVersion: null },
  });
  expect(saved.statusCode).toBe(200);
  expect(
    built!.runtime.app.getMaterialDetail(materialId).segments[0]!.translationNeedsReview,
  ).toBeUndefined();
  expect(await translations(revision.id)).toMatchObject([{ text: '我们学习。' }]);
});
