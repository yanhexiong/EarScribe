import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-transcript-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
});
afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});
async function upload(id: string, expectedRevisionId: string, filename: string, text: string) {
  const form = new FormData();
  form.set('expectedRevisionId', expectedRevisionId);
  form.set('document', new Blob([text]), filename);
  const request = new Request('http://localhost', { method: 'POST', body: form });
  return built.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${id}/transcript`,
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}
describe('existing material subtitle attachment', () => {
  it('adds real timed captions as a new revision without changing the old revision or media', async () => {
    const created = built.runtime.app.createMaterial({
      title: 'Bilibili',
      source: 'other',
      mediaId: 'existing-audio',
      durationMs: 10000,
      initialText: 'Old text.',
      initialSegments: [{ text: 'Old text.', textStartOffset: 0, textEndOffset: 9 }],
    });
    const old = structuredClone(created.revision);
    const result = await upload(
      created.material.id,
      old!.id,
      'original.srt',
      '1\n00:00:01,000 --> 00:00:03,000\nWe hear birds.\n',
    );
    expect(result.statusCode).toBe(200);
    const after = built.runtime.app.getMaterialDetail(created.material.id);
    expect(after.material.mediaId).toBe('existing-audio');
    expect(after.revision?.id).not.toBe(old!.id);
    expect(after.revision?.parentRevisionId).toBe(old!.id);
    expect(after.segments[0]).toMatchObject({
      text: 'We hear birds.',
      timeStartMs: 1000,
      timeEndMs: 3000,
    });
    expect(
      built.runtime.store.readFullSnapshot().materialRevisions.find((r) => r.id === old!.id),
    ).toEqual(old);
    expect(built.runtime.store.get('originalDocuments', after.revision!.id)).toBeDefined();
  });
  it('rejects stale revisions, unsupported files and captions beyond this video', async () => {
    const created = built.runtime.app.createMaterial({
      title: 'Short clip',
      source: 'manual',
      durationMs: 2000,
    });
    const subtitle = '1\n00:00:00,000 --> 00:00:05,000\nThis is too long.\n';
    expect((await upload(created.material.id, 'stale', 'original.srt', subtitle)).statusCode).toBe(
      409,
    );
    expect((await upload(created.material.id, '', 'subtitles.exe', subtitle)).statusCode).toBe(400);
    expect((await upload(created.material.id, '', 'original.srt', subtitle)).statusCode).toBe(400);
    expect(built.runtime.app.getMaterialDetail(created.material.id).revision).toBeNull();
  });
});
