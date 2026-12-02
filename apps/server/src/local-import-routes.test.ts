import { runtimeRecordDecoders } from '@listening/runtime';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import { JobRunner } from '../../worker/src/runner.js';
import { runTool, type ImportAsset, type StoredMedia } from '@listening/runtime';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;
async function multipart(
  fields: Record<string, string>,
  file?: { field: string; name: string; bytes: Uint8Array },
) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  if (file) {
    const copy = new Uint8Array(file.bytes);
    form.set(file.field, new Blob([copy.buffer]), file.name);
  }
  const request = new Request('http://localhost/upload', { method: 'POST', body: form });
  return {
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  };
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-local-api-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
});
afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});
describe('local parsing tasks', () => {
  it('keeps uploaded subtitles in a draft until start, persists a material, and deletes only task uploads', async () => {
    const uploaded = await built.server.inject({
      method: 'POST',
      url: '/api/v1/imports/local',
      ...(await multipart(
        { title: '字幕课', autoStart: 'false' },
        {
          field: 'document',
          name: 'lesson.srt',
          bytes: Buffer.from('1\n00:00:00,100 --> 00:00:00,800\nWe have two dogs.\n'),
        },
      )),
    });
    expect(uploaded.statusCode).toBe(202);
    const id = uploaded.json().data.jobId;
    expect(built.runtime.jobs.get(id)?.status).toBe('draft');
    expect(built.runtime.jobs.claim()).toBeUndefined();
    const asset = built.runtime.store.list('importAssets', runtimeRecordDecoders.importAssets)[0]!;
    expect(asset.taskId).toBe(id);
    if (process.platform !== 'win32')
      expect((await stat(join(dir, 'imports', asset.filename))).mode & 0o777).toBe(0o600);
    const edited = await built.server.inject({
      method: 'POST',
      url: `/api/v1/imports/local/${id}`,
      ...(await multipart({ title: '修改后的字幕课', expectedVersion: '1', autoStart: 'true' })),
    });
    expect(edited.statusCode).toBe(202);
    expect(edited.json().data.jobId).toBe(id);
    expect(built.runtime.jobs.get(id)?.inputVersion).toBe(2);
    await new JobRunner(built.runtime).runOnce();
    const done = built.runtime.jobs.get(id)!;
    expect(done.status).toBe('needs_review');
    const material = built.runtime.app.getMaterialDetail(
      (done.output as { materialId: string }).materialId,
    );
    expect(material.segments[0]).toMatchObject({
      timeStartMs: 100,
      timeEndMs: 800,
      text: 'We have two dogs.',
    });
    expect(
      (await built.server.inject({ method: 'DELETE', url: `/api/v1/jobs/${id}` })).statusCode,
    ).toBe(200);
    expect(built.runtime.jobs.get(id)).toBeUndefined();
    expect(built.runtime.store.list('importAssets')).toHaveLength(0);
    expect(built.runtime.store.readFullSnapshot().materials).toHaveLength(1);
    await expect(stat(join(dir, 'imports', asset.filename))).rejects.toThrow();
    const backup = await built.runtime.backups.create();
    expect(
      (await built.runtime.backups.validate(await readFile(join(dir, 'backups', backup.filename))))
        .materialCount,
    ).toBe(1);
  });
  it('rejects unsupported formats, oversized text, and user-supplied upload references without storing tasks', async () => {
    const bad = await built.server.inject({
      method: 'POST',
      url: '/api/v1/imports/local',
      ...(await multipart(
        { title: 'Bad' },
        { field: 'document', name: 'program.exe', bytes: Buffer.from('test') },
      )),
    });
    expect(bad.statusCode).toBe(400);
    expect(built.runtime.jobs.list()).toHaveLength(0);
    expect(built.runtime.store.list('importAssets')).toHaveLength(0);
    const forged = await built.server.inject({
      method: 'POST',
      url: '/api/v1/imports/local',
      ...(await multipart({ title: 'Bad', mediaUpload: '../../secret', text: 'Test' })),
    });
    expect(forged.statusCode).toBe(400);
    expect(built.runtime.jobs.list()).toHaveLength(0);
  });
  it('lets a failed parsing task replace its file and parameters then restart without changing its identity', async () => {
    const created = await built.server.inject({
      method: 'POST',
      url: '/api/v1/imports/local',
      ...(await multipart(
        { title: 'First', format: 'pdf' },
        { field: 'document', name: 'bad.pdf', bytes: Buffer.from('not a PDF') },
      )),
    });
    const id = created.json().data.jobId;
    await new JobRunner(built.runtime).runOnce();
    expect(built.runtime.jobs.get(id)?.status).toBe('failed');
    const old = built.runtime.store.list('importAssets', runtimeRecordDecoders.importAssets)[0]!;
    const version = built.runtime.jobs.get(id)!.inputVersion;
    const replaced = await built.server.inject({
      method: 'POST',
      url: `/api/v1/imports/local/${id}`,
      ...(await multipart(
        { title: 'Corrected', format: 'auto', expectedVersion: String(version) },
        { field: 'document', name: 'story.txt', bytes: Buffer.from('A complete story is ready.') },
      )),
    });
    expect(replaced.statusCode).toBe(202);
    expect(replaced.json().data.jobId).toBe(id);
    await expect(stat(join(dir, 'imports', old.filename))).rejects.toThrow();
    await new JobRunner(built.runtime).runOnce();
    const task = built.runtime.jobs.get(id)!;
    expect(task.status).toBe('needs_review');
    expect(task.error).toBeUndefined();
    expect(task.history.some((run) => run.status === 'failed')).toBe(true);
    expect(built.runtime.store.readFullSnapshot().materials[0]?.title).toBe('Corrected');
    expect(
      (
        await built.server.inject({
          method: 'POST',
          url: `/api/v1/imports/local/${id}`,
          ...(await multipart({
            title: 'Stale',
            format: 'auto',
            text: 'Text',
            removeDocument: 'true',
            expectedVersion: String(version),
          })),
        })
      ).statusCode,
    ).toBe(409);
  });
  it('preserves a compatible AAC track while importing a local video', async () => {
    const path = join(dir, 'tmp', 'fixture.mp4');
    await runTool(ffmpeg.path, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=32x32:r=10',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=8000',
      '-t',
      '1',
      '-c:v',
      'mpeg4',
      '-c:a',
      'aac',
      '-y',
      path,
    ]);
    const request = await built.server.inject({
      method: 'POST',
      url: '/api/v1/imports/local',
      ...(await multipart(
        { title: 'Video lesson', text: 'We can hear a sound.' },
        { field: 'video', name: 'video.mp4', bytes: await readFile(path) },
      )),
    });
    expect(request.statusCode).toBe(202);
    const id = request.json().data.jobId;
    await new JobRunner(built.runtime).runOnce();
    const task = built.runtime.jobs.get(id)!;
    expect(task.status).toBe('needs_review');
    const material = built.runtime.store.readFullSnapshot().materials[0]!;
    const media = built.runtime.store.get('media', material.mediaId!, runtimeRecordDecoders.media)!;
    expect(media.mimeType).toBe('audio/mp4');
    expect(media.filename).toMatch(/\.m4a$/u);
    const packetHashes = await Promise.all(
      [path, join(dir, 'media', media.filename)].map((audioPath) =>
        runTool(ffmpeg.path, [
          '-v',
          'error',
          '-i',
          audioPath,
          '-map',
          '0:a:0',
          '-c:a',
          'copy',
          '-f',
          'hash',
          '-hash',
          'sha256',
          '-',
        ]),
      ),
    );
    expect(packetHashes[1]).toBe(packetHashes[0]);
    expect(media.durationMs).toBeGreaterThanOrEqual(900);
    expect(media.durationMs).toBeLessThan(1500);
  });
});
