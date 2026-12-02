import { runtimeRecordDecoders } from '@listening/runtime';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;
let sourceBytes: Buffer;
const mediaId = 'audio-regions-fixture';

function wav(seconds = 4) {
  const sampleRate = 8000;
  const sampleCount = sampleRate * seconds;
  const bytes = Buffer.alloc(44 + sampleCount * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index += 1)
    bytes.writeInt16LE(
      Math.round(Math.sin((index / sampleRate) * 440 * 2 * Math.PI) * 1200),
      44 + index * 2,
    );
  return bytes;
}

function manualRegion(id: string, startMs = 1000, endMs = 2000) {
  return {
    id,
    startMs,
    endMs,
    kind: 'narration',
    action: 'skip',
    origin: 'user',
    label: '节目开场旁白',
  };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-audio-region-api-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
  sourceBytes = wav();
  await writeFile(join(dir, 'media', 'source.wav'), sourceBytes);
  built.runtime.store.put('media', mediaId, {
    id: mediaId,
    filename: 'source.wav',
    originalName: 'source.wav',
    mimeType: 'audio/wav',
    durationMs: 4000,
    size: sourceBytes.length,
    sha256: createHash('sha256').update(sourceBytes).digest('hex'),
    createdAt: new Date().toISOString(),
  });
});

afterEach(async () => {
  await built?.server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('audio region API', () => {
  it('rejects invalid media-relative ranges and stale concurrent edits without touching source media', async () => {
    const url = `/api/v1/media/${mediaId}/regions`;
    const audioPath = join(dir, 'media', 'source.wav');
    const before = await readFile(audioPath);

    const outOfBounds = await built.server.inject({
      method: 'PUT',
      url,
      payload: { expectedVersion: 0, regions: [manualRegion('bad', 3000, 4001)] },
    });
    expect(outOfBounds.statusCode).toBe(400);
    expect((await readFile(audioPath)).equals(before)).toBe(true);

    const [first, second] = await Promise.all([
      built.server.inject({
        method: 'PUT',
        url,
        payload: { expectedVersion: 0, regions: [manualRegion('first')] },
      }),
      built.server.inject({
        method: 'PUT',
        url,
        payload: { expectedVersion: 0, regions: [manualRegion('second', 1500, 2500)] },
      }),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    const winner = first.statusCode === 200 ? first : second;
    expect(winner.json().data).toMatchObject({ mediaId, version: 1, durationMs: 4000 });

    const stale = await built.server.inject({
      method: 'PUT',
      url,
      payload: { expectedVersion: 0, regions: [manualRegion('stale')] },
    });
    expect(stale.statusCode).toBe(409);
    expect((await readFile(audioPath)).equals(before)).toBe(true);
    expect(
      createHash('sha256')
        .update(await readFile(audioPath))
        .digest('hex'),
    ).toBe(built.runtime.store.get('media', mediaId, runtimeRecordDecoders.media)!.sha256);
  });

  it('round-trips editable regions through a full backup and restores them by media ID', async () => {
    const url = `/api/v1/media/${mediaId}/regions`;
    const created = await built.server.inject({
      method: 'PUT',
      url,
      payload: { expectedVersion: 0, regions: [manualRegion('narration')] },
    });
    expect(created.statusCode).toBe(200);

    const backup = await built.runtime.backups.create();
    const bytes = await readFile(join(dir, 'backups', backup.filename));
    const validated = await built.runtime.backups.validate(bytes);

    const replacement = await built.server.inject({
      method: 'PUT',
      url,
      payload: { expectedVersion: 1, regions: [manualRegion('replacement', 2500, 3500)] },
    });
    expect(replacement.statusCode).toBe(200);
    expect(replacement.json().data.regions[0].id).toBe('replacement');

    await built.runtime.backups.apply(validated.id);
    const restored = await built.server.inject(url);
    expect(restored.statusCode).toBe(200);
    expect(restored.json().data).toMatchObject({
      mediaId,
      version: 1,
      regions: [
        {
          id: 'narration',
          startMs: 1000,
          endMs: 2000,
          kind: 'narration',
          action: 'skip',
        },
      ],
    });
    const restoredMedia = built.runtime.store.get('media', mediaId, runtimeRecordDecoders.media)!;
    const restoredBytes = await readFile(join(dir, 'media', restoredMedia.filename));
    expect(createHash('sha256').update(restoredBytes).digest('hex')).toBe(restoredMedia.sha256);
  });

  it('queues an audio analysis task for a material that references the stored media', async () => {
    const material = built.runtime.app.createMaterial({
      title: 'Audio-region task fixture',
      mediaId,
      durationMs: 4000,
    });
    const response = await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${material.material.id}/analyze-audio`,
      payload: { processingOptions: { splitOnCommas: false, maxSentenceWords: 10 } },
    });
    expect(response.statusCode).toBe(202);
    const taskId = response.json().data.jobId;
    expect(built.runtime.jobs.get(taskId)).toMatchObject({
      type: 'analyze_audio',
      input: {
        materialId: material.material.id,
        processingOptions: {
          splitOnCommas: false,
          maxSentenceWords: 10,
          audio: {
            enabled: true,
            minSilenceMs: 3000,
            noiseDb: -40,
            paddingMs: 200,
            defaultAction: 'skip',
          },
        },
      },
    });
    const duplicate = await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${material.material.id}/analyze-audio`,
      payload: { processingOptions: { splitOnCommas: false, maxSentenceWords: 10 } },
    });
    expect(duplicate.json().data.jobId).toBe(taskId);
    const changed = await built.server.inject({
      method: 'POST',
      url: `/api/v1/materials/${material.material.id}/analyze-audio`,
      payload: { processingOptions: { splitOnCommas: false, maxSentenceWords: 11 } },
    });
    expect(changed.json().data.jobId).not.toBe(taskId);
    expect(built.runtime.jobs.get(taskId)?.input.processingOptions).toMatchObject({
      maxSentenceWords: 10,
    });
    expect(
      built.runtime.jobs.get(changed.json().data.jobId)?.input.processingOptions,
    ).toMatchObject({ maxSentenceWords: 11 });
  });
});
