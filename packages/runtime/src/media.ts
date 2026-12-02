import { runtimeRecordDecoders } from '@listening/runtime';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat, rename, unlink, readFile, writeFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { mediaTool, resolveMediaTool } from './media-tools.js';
import { parseWavDurationMs } from './wav.js';
import { parseMp3DurationMs } from './mp3.js';
import type { SqliteStore } from '@listening/storage';
export interface StoredMedia {
  id: string;
  originalName: string;
  filename: string;
  mimeType: string;
  durationMs: number;
  size: number;
  sha256: string;
  createdAt: string;
}
export function runTool(
  binary: string,
  args: string[],
  timeout = 120000,
  signal?: AbortSignal,
  onStdout?: (chunk: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('媒体处理已停止'));
      return;
    }
    const p = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '',
      errors = '';
    let failure: unknown;
    let hasFailure = false;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const failAfterExit = (error: unknown) => {
      if (hasFailure || settled) return;
      hasFailure = true;
      failure = error;
      p.kill('SIGKILL');
    };
    const rejectOnce = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const timer = setTimeout(() => {
      const timeout = new Error('音频处理超时') as Error & {
        code: string;
        statusCode: number;
      };
      timeout.code = 'operation_timeout';
      timeout.statusCode = 504;
      failAfterExit(timeout);
    }, timeout);
    const abort = () => {
      failAfterExit(signal?.reason ?? new Error('媒体处理已停止'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    p.stdout.on('data', (c) => {
      output += c.toString();
      try {
        onStdout?.(c.toString());
      } catch (error) {
        failAfterExit(error);
      }
      if (output.length > 1024 * 1024) {
        failAfterExit(new Error('媒体工具输出超过限制'));
      }
    });
    p.stderr.on('data', (c) => {
      errors = (errors + c.toString()).slice(-4000);
    });
    p.on('error', (error) => {
      const reason = hasFailure ? failure : error;
      if (p.pid === undefined) rejectOnce(reason);
      else failAfterExit(reason);
    });
    p.on('close', (code) => {
      if (hasFailure) {
        rejectOnce(failure);
      } else if (code === 0) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(output);
      } else {
        rejectOnce(new Error(`音频处理失败 (${code}): ${errors.slice(-700)}`));
      }
    });
  });
}
export async function probe(path: string, signal?: AbortSignal, dataDir?: string): Promise<number> {
  const raw = await runTool(
    mediaTool('ffprobe', dataDir),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path],
    30000,
    signal,
  );
  signal?.throwIfAborted();
  const duration = Number(JSON.parse(raw).format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取有效音频时长');
  return Math.round(duration * 1000);
}

async function probeStagedAudio(
  path: string,
  extension: string,
  dir: string,
  signal?: AbortSignal,
) {
  const parse =
    extension === '.wav' ? parseWavDurationMs : extension === '.mp3' ? parseMp3DurationMs : null;
  if (!parse || resolveMediaTool('ffprobe', dir)) {
    try {
      return await probe(path, signal, dir);
    } catch (error) {
      if (!parse || !(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
        throw error;
    }
  }
  const duration = parse(await readFile(path, { signal }));
  if (!duration) throw new Error('无法读取有效音频时长');
  return duration;
}
export async function saveMedia<State>(
  dir: string,
  store: SqliteStore<State>,
  stream: Readable,
  name: string,
  beforeCommit?: () => void,
  signal?: AbortSignal,
): Promise<StoredMedia> {
  const extension = extname(name).toLowerCase();
  if (!['.mp3', '.m4a', '.wav', '.ogg', '.webm', '.mp4'].includes(extension))
    throw new Error('支持 MP3、M4A、WAV、OGG、WebM 音频');
  const tmp = join(dir, 'tmp', randomUUID() + extension);
  try {
    await pipeline(stream, createWriteStream(tmp, { mode: 0o600 }), { signal });
    signal?.throwIfAborted();
    return await saveMediaFromPath(dir, store, tmp, name, beforeCommit, signal);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

/** Validates and commits an upload that has already been staged on disk. */
export async function saveMediaFromPath<State>(
  dir: string,
  store: SqliteStore<State>,
  stagedPath: string,
  name: string,
  beforeCommit?: () => void,
  signal?: AbortSignal,
  attach?: (media: StoredMedia) => void,
): Promise<StoredMedia> {
  const extension = extname(name).toLowerCase();
  if (!['.mp3', '.m4a', '.wav', '.ogg', '.webm', '.mp4'].includes(extension))
    throw new Error('支持 MP3、M4A、WAV、OGG、WebM 音频');
  const id = randomUUID();
  let committedPath: string | undefined;
  try {
    signal?.throwIfAborted();
    const durationMs = await probeStagedAudio(stagedPath, extension, dir, signal);
    const details = await stat(stagedPath);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(stagedPath, { signal })) hash.update(chunk);
    const digest = hash.digest('hex');
    signal?.throwIfAborted();
    beforeCommit?.();
    signal?.throwIfAborted();
    const filename = id + extension;
    committedPath = join(dir, 'media', filename);
    await rename(stagedPath, committedPath);
    const media = {
      id,
      originalName: name,
      filename,
      mimeType:
        extension === '.wav'
          ? 'audio/wav'
          : extension === '.mp3'
            ? 'audio/mpeg'
            : extension === '.m4a'
              ? 'audio/mp4'
              : extension === '.ogg'
                ? 'audio/ogg'
                : extension === '.webm'
                  ? 'audio/webm'
                  : 'video/mp4',
      durationMs,
      size: details.size,
      sha256: digest,
      createdAt: new Date().toISOString(),
    };
    const result = store.transaction(() => {
      signal?.throwIfAborted();
      beforeCommit?.();
      const existing = store
        .list('media', runtimeRecordDecoders.media)
        .find((item) => item.sha256 === digest);
      if (!existing) store.put('media', id, media);
      attach?.(existing ?? media);
      return existing ?? media;
    });
    if (result.id !== media.id) await unlink(committedPath).catch(() => {});
    return result;
  } catch (error) {
    await unlink(stagedPath).catch(() => {});
    if (committedPath) await unlink(committedPath).catch(() => {});
    throw error;
  }
}
export async function clipAudio(
  dir: string,
  media: StoredMedia,
  startMs: number,
  endMs: number,
  format: 'mp3' | 'wav' = 'mp3',
  signal?: AbortSignal,
): Promise<{ path: string; offsetMs: number }> {
  const path = join(dir, 'tmp', randomUUID() + '.' + format);
  try {
    await runTool(
      mediaTool('ffmpeg', dir),
      [
        '-v',
        'error',
        '-ss',
        String(startMs / 1000),
        '-i',
        join(dir, 'media', media.filename),
        '-t',
        String((endMs - startMs) / 1000),
        '-ac',
        '1',
        '-ar',
        '16000',
        ...(format === 'wav' ? ['-c:a', 'pcm_s16le'] : ['-b:a', '48k']),
        '-y',
        path,
      ],
      120000,
      signal,
    );
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  }
  return { path, offsetMs: startMs };
}
