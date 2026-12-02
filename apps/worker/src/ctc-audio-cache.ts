import { open, mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { StoredMedia } from '@listening/runtime';
import {
  CTC_EMISSIONS_MAX_BYTES,
  ctcAudioCachePath,
  pruneCtcEmissions,
  touchCtcAudioCache,
} from '@listening/materials';

const pending = new Map<string, Promise<{ path: string; temporary: boolean }>>();

type ClipAudio = (
  dir: string,
  media: StoredMedia,
  startMs: number,
  endMs: number,
  format: 'wav',
  signal?: AbortSignal,
) => Promise<{ path: string; offsetMs: number }>;

function decodeWavHeader(header: Buffer) {
  return (
    header.length >= 44 &&
    header.toString('ascii', 0, 4) === 'RIFF' &&
    header.toString('ascii', 8, 12) === 'WAVE' &&
    header.readUInt16LE(20) === 1 &&
    header.readUInt16LE(22) === 1 &&
    header.readUInt32LE(24) === 16_000 &&
    header.readUInt16LE(34) === 16
  );
}

async function isCanonicalPcm(path: string) {
  try {
    const file = await open(path, 'r');
    try {
      const header = Buffer.alloc(44);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      return bytesRead === header.length && decodeWavHeader(header);
    } finally {
      await file.close();
    }
  } catch {
    return false;
  }
}

export async function ensureCtcAudioCache(
  dataDir: string,
  media: StoredMedia,
  clipAudio: ClipAudio,
  signal?: AbortSignal,
  maxCacheBytes = CTC_EMISSIONS_MAX_BYTES,
) {
  if (!/^[a-f0-9]{64}$/i.test(media.sha256)) throw new Error('媒体内容 SHA256 无效');
  signal?.throwIfAborted();
  const path = ctcAudioCachePath(dataDir, media.id, media.sha256);
  if (await isCanonicalPcm(path)) {
    const info = await stat(path);
    if (info.size <= maxCacheBytes) {
      await touchCtcAudioCache(path);
      await pruneCtcEmissions(dataDir, undefined, `audio:${basename(path)}`);
      return { path, temporary: false };
    }
    await rm(path, { force: true });
  }
  let work = pending.get(path);
  if (!work) {
    work = (async () => {
      await mkdir(dirname(path), { recursive: true });
      const current = await isCanonicalPcm(path);
      if (current) {
        const info = await stat(path);
        if (info.size <= maxCacheBytes) return { path, temporary: false };
      }
      await rm(path, { force: true });
      const generated = await clipAudio(dataDir, media, 0, media.durationMs, 'wav', signal);
      try {
        signal?.throwIfAborted();
        const info = await stat(generated.path);
        if (info.size < 44 || !(await isCanonicalPcm(generated.path)))
          throw new Error('整轨 CTC WAV 格式无效');
        if (info.size > maxCacheBytes) return { path: generated.path, temporary: true };
        await rename(generated.path, path);
      } catch (error) {
        await rm(generated.path, { force: true });
        throw error;
      }
      await touchCtcAudioCache(path);
      await pruneCtcEmissions(dataDir, undefined, `audio:${basename(path)}`);
      return { path, temporary: false };
    })().finally(() => pending.delete(path));
    pending.set(path, work);
  }
  return work;
}
