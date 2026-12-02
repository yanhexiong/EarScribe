import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeEnglishCtcEmissionsForMedia } from '@listening/materials';
import { ensureCtcAudioCache } from './ctc-audio-cache.js';
import type { StoredMedia } from '@listening/runtime';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function pcmHeader() {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  return header;
}

it('reuses canonical full-track PCM and removes it with the media emissions owner', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ctc-audio-cache-'));
  dirs.push(dataDir);
  const media: StoredMedia = {
    id: 'media-a',
    originalName: 'audio.mp3',
    filename: 'audio.mp3',
    mimeType: 'audio/mpeg',
    durationMs: 1000,
    size: 12,
    sha256: 'a'.repeat(64),
    createdAt: new Date(0).toISOString(),
  };
  const generated = join(dataDir, 'generated.wav');
  const clipAudio = vi.fn(async () => {
    await writeFile(generated, pcmHeader());
    return { path: generated, offsetMs: 0 };
  });
  const result = await ensureCtcAudioCache(dataDir, media, clipAudio);
  const path = result.path;
  expect(result.temporary).toBe(false);
  expect(await readFile(path)).toEqual(pcmHeader());
  await expect(ensureCtcAudioCache(dataDir, media, clipAudio)).resolves.toEqual({
    path,
    temporary: false,
  });
  expect(clipAudio).toHaveBeenCalledTimes(1);

  removeEnglishCtcEmissionsForMedia(dataDir, media.id);
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('uses a temporary WAV when the canonical track cannot fit the shared cache budget', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ctc-audio-cache-limit-'));
  dirs.push(dataDir);
  const media: StoredMedia = {
    id: 'media-large',
    originalName: 'large.mp3',
    filename: 'large.mp3',
    mimeType: 'audio/mpeg',
    durationMs: 1000,
    size: 12,
    sha256: 'd'.repeat(64),
    createdAt: new Date(0).toISOString(),
  };
  const generated = join(dataDir, 'temporary.wav');
  const clipAudio = vi.fn(async () => {
    await writeFile(generated, pcmHeader());
    return { path: generated, offsetMs: 0 };
  });

  const result = await ensureCtcAudioCache(dataDir, media, clipAudio, undefined, 32);
  expect(result.temporary).toBe(true);
  expect(result.path).toBe(generated);
  await expect(readFile(result.path)).resolves.toEqual(pcmHeader());
});
