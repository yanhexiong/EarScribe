import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { mediaTool } from './media-tools.js';
import type {
  AudioRegion,
  AudioRegionAnalysisReport,
  AudioRegionDetectionProgress,
  AudioRegionDetectionSettings,
} from '@listening/contracts';

const DEFAULT_MINIMUM_SILENCE_MS = 3000;
const DEFAULT_NOISE_DB = -40;
const DEFAULT_PADDING_MS = 200;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 8 * 1024 * 1024;

export interface AudioRegionCommandResult {
  stdout: string;
  stderr: string;
}

export type AudioRegionCommandRunner = (
  binaryPath: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
  onProgress?: (processedMs: number) => void,
) => Promise<AudioRegionCommandResult>;

export interface DetectAudioRegionsInput {
  mediaId: string;
  /** Absolute path to the existing stored media file. It is opened read-only. */
  audioPath: string;
  /** Duration of the original media timeline, also used to clamp trailing silence. */
  durationMs: number;
}

export interface DetectAudioRegionsOptions {
  minimumSilenceMs?: number;
  noiseDb?: number;
  paddingMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  ffmpegPath?: string;
  runner?: AudioRegionCommandRunner;
  onProgress?: (progress: AudioRegionDetectionProgress) => void;
  now?: () => Date;
  createId?: () => string;
}

interface SilenceInterval {
  startMs: number;
  endMs: number;
}

export interface SpeechPauseInterval {
  startMs: number;
  endMs: number;
}

interface DetectionDefaults {
  minimumSilenceMs: number;
  minimumAllowedMs: number;
  noiseDb: number;
  paddingMs: number;
}

export function parseSilenceIntervals(stderr: string, durationMs: number): SilenceInterval[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const intervals: SilenceInterval[] = [];
  let pendingStart: number | undefined;

  for (const line of stderr.split(/\r?\n/)) {
    const start = /\bsilence_start:\s*(-?\d+(?:\.\d+)?)/.exec(line);
    if (start) {
      const value = Number(start[1]);
      if (Number.isFinite(value) && pendingStart === undefined) pendingStart = value;
      continue;
    }

    const end = /\bsilence_end:\s*(-?\d+(?:\.\d+)?)/.exec(line);
    if (!end) continue;
    const endSeconds = Number(end[1]);
    if (!Number.isFinite(endSeconds)) continue;

    const duration = /\bsilence_duration:\s*(\d+(?:\.\d+)?)/.exec(line);
    const startSeconds = pendingStart ?? (duration ? endSeconds - Number(duration[1]) : Number.NaN);
    pendingStart = undefined;
    appendInterval(intervals, startSeconds, endSeconds, durationMs);
  }

  if (pendingStart !== undefined)
    appendInterval(intervals, pendingStart, durationMs / 1000, durationMs);
  intervals.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return mergeIntervals(intervals);
}

export function detectAudioRegions(
  input: DetectAudioRegionsInput,
  options: DetectAudioRegionsOptions = {},
): Promise<AudioRegionAnalysisReport> {
  return detect(input, options);
}

/** Finds short speech pauses for alignment without creating persistable skip regions. */
export async function detectSpeechPauses(
  input: DetectAudioRegionsInput,
  options: DetectAudioRegionsOptions = {},
): Promise<SpeechPauseInterval[]> {
  const settings = detectionSettings(options, {
    minimumSilenceMs: 350,
    minimumAllowedMs: 100,
    noiseDb: -35,
    paddingMs: 0,
  });
  const silent = await detectSilenceIntervals(input, options, settings);
  return withPadding(silent, input.durationMs, settings.paddingMs);
}

async function detect(
  input: DetectAudioRegionsInput,
  options: DetectAudioRegionsOptions,
): Promise<AudioRegionAnalysisReport> {
  const settings = detectionSettings(options, {
    minimumSilenceMs: DEFAULT_MINIMUM_SILENCE_MS,
    minimumAllowedMs: 1000,
    noiseDb: DEFAULT_NOISE_DB,
    paddingMs: DEFAULT_PADDING_MS,
  });
  const silent = await detectSilenceIntervals(input, options, settings);
  const regions = withPadding(silent, input.durationMs, settings.paddingMs).map(
    (interval): AudioRegion => ({
      id: (options.createId ?? randomUUID)(),
      startMs: interval.startMs,
      endMs: interval.endMs,
      kind: 'silence',
      action: 'skip',
      origin: 'detected',
      label: null,
    }),
  );
  return {
    mediaId: input.mediaId,
    durationMs: input.durationMs,
    version: 0,
    detectedAt: (options.now ?? (() => new Date()))().toISOString(),
    analysisComplete: true,
    settings,
    regions,
  };
}

async function detectSilenceIntervals(
  input: DetectAudioRegionsInput,
  options: DetectAudioRegionsOptions,
  settings: AudioRegionDetectionSettings,
): Promise<SilenceInterval[]> {
  const timeoutMs = boundedTimeout(options.timeoutMs);
  if (!input.mediaId.trim()) throw new Error('媒体 ID 不能为空');
  if (!input.audioPath.trim()) throw new Error('音频文件路径不能为空');
  if (!isAbsolute(input.audioPath)) throw new Error('音频文件路径必须是绝对路径');
  if (!Number.isSafeInteger(input.durationMs) || input.durationMs <= 0)
    throw new Error('媒体时长必须是正整数毫秒');
  if (options.signal?.aborted) throw abortedError(options.signal);

  const binaryPath = options.ffmpegPath ?? mediaTool('ffmpeg');
  if (!binaryPath) throw new Error('当前平台没有可用的 FFmpeg');
  const notify = (stage: AudioRegionDetectionProgress['stage'], processedMs: number | null) => {
    try {
      options.onProgress?.({
        stage,
        progress: processedMs === null ? null : Math.min(1, processedMs / input.durationMs),
        processedMs,
        durationMs: input.durationMs,
      });
    } catch {
      // Progress reporting is observational and cannot fail the media task.
    }
  };

  notify('starting', 0);
  const result = await (options.runner ?? runFfmpeg)(
    binaryPath,
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'info',
      '-i',
      input.audioPath,
      '-map',
      '0:a:0',
      '-af',
      `silencedetect=noise=${settings.noiseDb}dB:d=${settings.minimumSilenceMs / 1000}`,
      '-progress',
      'pipe:1',
      '-nostats',
      '-f',
      'null',
      '-',
    ],
    timeoutMs,
    options.signal,
    (processedMs) => notify('scanning', Math.min(input.durationMs, processedMs)),
  );

  if (options.signal?.aborted) throw abortedError(options.signal);
  const intervals = parseSilenceIntervals(result.stderr, input.durationMs).filter(
    (interval) => interval.endMs - interval.startMs >= settings.minimumSilenceMs,
  );
  notify('complete', input.durationMs);
  return intervals;
}

function detectionSettings(
  options: DetectAudioRegionsOptions,
  defaults: DetectionDefaults,
): AudioRegionDetectionSettings {
  const noiseDb = options.noiseDb ?? defaults.noiseDb;
  const minimumSilenceMs = options.minimumSilenceMs ?? defaults.minimumSilenceMs;
  const paddingMs = options.paddingMs ?? defaults.paddingMs;
  if (!Number.isFinite(noiseDb) || noiseDb < -80 || noiseDb > -10)
    throw new Error('静音阈值必须介于 -80 dB 和 -10 dB 之间');
  if (
    !Number.isSafeInteger(minimumSilenceMs) ||
    minimumSilenceMs < defaults.minimumAllowedMs ||
    minimumSilenceMs > 60000
  )
    throw new Error(`最短静音时长必须介于 ${defaults.minimumAllowedMs} 和 60000 毫秒之间`);
  if (!Number.isSafeInteger(paddingMs) || paddingMs < 0 || paddingMs > 1000)
    throw new Error('静音边界保留时长必须介于 0 和 1000 毫秒之间');
  if (paddingMs * 2 >= minimumSilenceMs)
    throw new Error('静音边界保留时长的两倍必须小于最短静音时长');
  return {
    algorithm: 'ffmpeg-silencedetect',
    noiseDb,
    minimumSilenceMs,
    paddingMs,
  };
}

function boundedTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > MAX_TIMEOUT_MS)
    throw new Error(`静音检测超时必须介于 1000 和 ${MAX_TIMEOUT_MS} 毫秒之间`);
  return timeout;
}

function appendInterval(
  target: SilenceInterval[],
  startSeconds: number,
  endSeconds: number,
  durationMs: number,
) {
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds)
    return;
  const startMs = Math.max(0, Math.min(durationMs, Math.round(startSeconds * 1000)));
  const endMs = Math.max(0, Math.min(durationMs, Math.round(endSeconds * 1000)));
  if (endMs > startMs) target.push({ startMs, endMs });
}

function mergeIntervals(intervals: SilenceInterval[]): SilenceInterval[] {
  const result: SilenceInterval[] = [];
  for (const interval of intervals) {
    const previous = result.at(-1);
    if (previous && interval.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, interval.endMs);
    } else {
      result.push({ ...interval });
    }
  }
  return result;
}

function withPadding(
  intervals: SilenceInterval[],
  durationMs: number,
  paddingMs: number,
): SilenceInterval[] {
  return intervals
    .map((interval) => ({
      startMs: interval.startMs === 0 ? 0 : interval.startMs + paddingMs,
      endMs: interval.endMs === durationMs ? durationMs : interval.endMs - paddingMs,
    }))
    .filter((interval) => interval.endMs > interval.startMs);
}

function abortedError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('静音检测已停止');
}

const runFfmpeg: AudioRegionCommandRunner = (binaryPath, args, timeoutMs, signal, onProgress) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError(signal));
      return;
    }
    const child = spawn(binaryPath, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutBuffer = '';
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else
        resolve({
          stdout: Buffer.concat(stdout, stdoutBytes).toString('utf8'),
          stderr: Buffer.concat(stderr, stderrBytes).toString('utf8'),
        });
    };
    const abort = () => {
      child.kill('SIGKILL');
      finish(abortedError(signal!));
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('静音检测超时'));
    }, timeoutMs);

    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        child.kill('SIGKILL');
        finish(new Error('FFmpeg 静音检测进度输出超过限制'));
        return;
      }
      stdout.push(chunk);
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const match = /^out_time_ms=(\d+)$/.exec(line);
        if (match) onProgress?.(Math.round(Number(match[1]) / 1000));
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_STDERR_BYTES) {
        child.kill('SIGKILL');
        finish(new Error('FFmpeg 静音检测日志超过限制'));
        return;
      }
      stderr.push(chunk);
    });
    child.on('error', () => finish(new Error('无法启动 FFmpeg 静音检测')));
    child.on('close', (code) => {
      if (code === 0) finish();
      else if (!settled) finish(new Error(`FFmpeg 静音检测失败 (${code ?? 'unknown'})`));
    });
  });
