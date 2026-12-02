import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaTool } from './media-tools.js';

/** Pre-computed waveform so the browser streams audio instead of decoding the whole file. */
export interface WaveformPeaks {
  version: 1;
  peaksPerSecond: number;
  durationMs: number;
  /** Per-bucket absolute maximum, scaled so the loudest bucket is 255. */
  peaks: number[];
}

export const WAVEFORM_PEAKS_PER_SECOND = 100;
const SAMPLE_RATE = 8000;
const MAX_COMPUTE_TIMEOUT_MS = 55_000;

interface SharedWork<T> {
  controller: AbortController;
  consumers: number;
  settled: boolean;
  promise: Promise<T>;
}

const inflight = new Map<string, SharedWork<WaveformPeaks>>();

async function consumeShared<T>(
  workMap: Map<string, SharedWork<T>>,
  key: string,
  signal: AbortSignal | undefined,
  start: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  let work = workMap.get(key);
  if (!work) {
    const controller = new AbortController();
    const created: SharedWork<T> = {
      controller,
      consumers: 0,
      settled: false,
      promise: Promise.resolve(undefined as T),
    };
    created.promise = start(controller.signal).finally(() => {
      created.settled = true;
      if (workMap.get(key) === created) workMap.delete(key);
    });
    workMap.set(key, created);
    work = created;
  }

  work.consumers += 1;
  let onAbort: (() => void) | undefined;
  try {
    if (!signal) return await work.promise;
    const aborted = new Promise<T>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException('已取消', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([work.promise, aborted]);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    work.consumers -= 1;
    if (work.consumers === 0 && !work.settled) {
      if (workMap.get(key) === work) workMap.delete(key);
      work.controller.abort(signal?.reason);
      await work.promise.catch(() => undefined);
    }
  }
}

function boundedTimeout(timeoutMs: number | undefined): number {
  return Number.isFinite(timeoutMs)
    ? Math.max(1, Math.min(timeoutMs!, MAX_COMPUTE_TIMEOUT_MS))
    : MAX_COMPUTE_TIMEOUT_MS;
}

/** Streams 8 kHz mono PCM out of FFmpeg; memory stays at one value per bucket. */
export function computeWaveformPeaks(
  path: string,
  options: { ffmpegPath?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<WaveformPeaks> {
  options.signal?.throwIfAborted();
  const binary = options.ffmpegPath ?? mediaTool('ffmpeg');
  if (!binary) return Promise.reject(new Error('当前平台没有可用的 FFmpeg'));
  const bucket = SAMPLE_RATE / WAVEFORM_PEAKS_PER_SECOND;
  return new Promise((resolve, reject) => {
    const child = spawn(
      binary,
      [
        '-hide_banner',
        '-nostdin',
        '-v',
        'error',
        '-i',
        path,
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        String(SAMPLE_RATE),
        '-f',
        's16le',
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    let abort = () => {};
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    };
    const rejectOnce = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      const timeout = new Error('波形计算超时') as Error & {
        code: string;
        statusCode: number;
      };
      timeout.code = 'operation_timeout';
      timeout.statusCode = 504;
      rejectOnce(timeout);
    }, boundedTimeout(options.timeoutMs));
    abort = () => {
      child.kill('SIGKILL');
      rejectOnce(options.signal?.reason ?? new DOMException('已取消', 'AbortError'));
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    const raw: number[] = [];
    let carry: Buffer | null = null;
    let samples = 0;
    let current = 0;
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      const data = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = data.length - (data.length % 2);
      carry = usable < data.length ? data.subarray(usable) : null;
      for (let offset = 0; offset < usable; offset += 2) {
        const value = Math.abs(data.readInt16LE(offset));
        if (value > current) current = value;
        if (++samples % bucket === 0) {
          raw.push(current);
          current = 0;
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString();
    });
    child.on('error', (error) => {
      rejectOnce(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) return rejectOnce(new Error(`波形计算失败（${code}）：${stderr.trim()}`));
      if (samples % bucket) raw.push(current);
      const loudest = Math.max(1, ...raw);
      settled = true;
      cleanup();
      resolve({
        version: 1,
        peaksPerSecond: WAVEFORM_PEAKS_PER_SECOND,
        durationMs: Math.round((samples / SAMPLE_RATE) * 1000),
        peaks: raw.map((value) => Math.round((value / loudest) * 255)),
      });
    });
  });
}

/** Cached by content hash beside the media; concurrent requests share one FFmpeg run. */
export async function waveformPeaks(
  dataDir: string,
  media: { filename: string; sha256: string },
  options: { ffmpegPath?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<WaveformPeaks> {
  if (!/^[a-f0-9]{64}$/u.test(media.sha256)) throw new Error('媒体校验值无效');
  options.signal?.throwIfAborted();
  const directory = join(dataDir, 'media', 'waveforms');
  const cached = join(directory, media.sha256 + '.v1.json');
  try {
    const value = JSON.parse(await readFile(cached, 'utf8')) as WaveformPeaks;
    options.signal?.throwIfAborted();
    return value;
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason ?? error;
  }
  options.signal?.throwIfAborted();
  return consumeShared(inflight, cached, options.signal, async (signal) => {
    const peaks = await computeWaveformPeaks(join(dataDir, 'media', media.filename), {
      ffmpegPath: options.ffmpegPath ?? mediaTool('ffmpeg', dataDir),
      signal,
      timeoutMs: options.timeoutMs,
    });
    signal.throwIfAborted();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = cached + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(peaks), { signal });
      signal.throwIfAborted();
      await rename(temporary, cached);
      return peaks;
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  });
}
