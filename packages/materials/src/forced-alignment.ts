import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createProgressReporter, MAX_ALIGNMENT_STDERR_BYTES } from './forced-alignment-progress.js';
import { resultFromEcho } from './forced-alignment-result.js';
import type { AudioTextAlignmentResult, ParsedDocument, ParsedAudioMetadata } from './types.js';
import type { EchoResult, EchoTimelineEntry, SourceMapText } from './forced-alignment-result.js';

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_STDOUT_BYTES = 24 * 1024 * 1024;
const HEADER_LABEL_PART = /^\p{Lu}[\p{L}\p{M}'’.-]*(?:\s+\p{Lu}[\p{L}\p{M}'’.-]*){0,2}$/u;

export interface EchogardenAudioMetadata extends ParsedAudioMetadata {
  durationMs: number;
  originalOffsetMs?: number;
  mediaId?: string;
}

export interface AcousticAlignmentInput {
  document: ParsedDocument;
  audioPath: string;
  /** Full-track canonical PCM used to key and slice prepared CTC emissions. */
  emissionsAudioPath?: string;
  /** Absolute milliseconds in emissionsAudioPath, before originalOffsetMs is applied. */
  emissionRangeMs?: { startMs: number; endMs: number };
  audio: EchogardenAudioMetadata;
  signal?: AbortSignal;
  timeoutMs?: number;
  cpuThreads?: number;
  windowWorkers?: number;
  onProgress?: (progress: AcousticAlignmentProgress) => void;
}

export interface AcousticAlignmentPreparationInput {
  audioPath: string;
  mediaId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  cpuThreads?: number;
  windowWorkers?: number;
  onProgress?: (progress: AcousticAlignmentProgress) => void;
}

export interface AcousticAlignmentProgress {
  unit?: 'bytes' | 'seconds' | 'count';
  unitLabel?: string;
  completed?: number;
  total?: number;
  label: string;
  status: 'running' | 'completed';
  durationMs?: number;
}

export type EchogardenAlignmentInput = AcousticAlignmentInput;

export interface AcousticAlignerPort {
  align(input: AcousticAlignmentInput): Promise<AudioTextAlignmentResult>;
  prepareEmissions?(input: AcousticAlignmentPreparationInput): Promise<void>;
  hasPreparedEmissions?(input: AcousticAlignmentPreparationInput): Promise<boolean>;
}

export type EchogardenAlignerPort = AcousticAlignerPort;

export interface EchogardenAlignerOptions {
  scriptPath?: string;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  ffmpegPath?: () => string | undefined;
}

interface EchoRequest {
  audioPath: string;
  transcript: string;
  language: string;
}

function isSpeakerHeader(line: string): boolean {
  const value = line.trim().replace(/[:：]$/u, '');
  const parts = value.split(/\s*[/|,–—]\s*/u);
  return (
    parts.length >= 2 &&
    parts.length <= 3 &&
    parts.every((part) => HEADER_LABEL_PART.test(part.trim()))
  );
}

function speakerHeaderRanges(document: ParsedDocument): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  for (const segment of document.segments) {
    const start = Math.max(0, segment.startOffset);
    const limit = Math.min(document.text.length, segment.endOffset);
    if (limit <= start) continue;

    let firstLineStart = start;
    while (
      firstLineStart < limit &&
      (document.text[firstLineStart] === ' ' || document.text[firstLineStart] === '\t')
    ) {
      firstLineStart += 1;
    }
    let lineEnd = firstLineStart;
    while (lineEnd < limit && document.text[lineEnd] !== '\n' && document.text[lineEnd] !== '\r') {
      lineEnd += 1;
    }
    if (!isSpeakerHeader(document.text.slice(firstLineStart, lineEnd))) continue;

    let end = lineEnd;
    while (end < limit && (document.text[end] === '\n' || document.text[end] === '\r')) {
      end += 1;
    }
    ranges.push({ start, end });
  }
  return ranges;
}

export function withoutSpeakerHeaders(document: ParsedDocument): SourceMapText {
  const ranges = speakerHeaderRanges(document);
  const removedAt = new Uint8Array(document.text.length);
  for (const range of ranges) removedAt.fill(1, range.start, range.end);

  let text = '';
  const sourceOffsets: number[] = [];
  for (let index = 0; index < document.text.length; index += 1) {
    if (removedAt[index]) continue;
    text += document.text[index];
    sourceOffsets.push(index);
  }
  return { text, sourceOffsets };
}

function parseEchoResult(value: unknown, expectedTranscript: string): EchoResult {
  if (!value || typeof value !== 'object') throw new Error('Echogarden returned invalid JSON.');
  const result = value as Partial<EchoResult>;
  if (
    result.schemaVersion !== 1 ||
    result.engine !== 'echogarden-3.4.0-dtw' ||
    result.transcript !== expectedTranscript ||
    !Array.isArray(result.timeline) ||
    !Array.isArray(result.wordTimeline)
  ) {
    throw new Error('Echogarden result did not preserve the source text and UTF-16 offsets.');
  }
  for (const entry of [...result.timeline, ...result.wordTimeline]) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.type !== 'string' ||
      !Number.isFinite(entry.startTime) ||
      !Number.isFinite(entry.endTime)
    ) {
      throw new Error('Echogarden returned a malformed alignment entry.');
    }
  }
  for (const entry of result.wordTimeline) {
    if (!Number.isInteger(entry.startOffsetUtf16) || !Number.isInteger(entry.endOffsetUtf16)) {
      throw new Error('Echogarden word timing is missing UTF-16 source offsets.');
    }
  }
  return result as EchoResult;
}

function abortError(): Error {
  const error = new Error('Echogarden alignment was cancelled.');
  error.name = 'AbortError';
  return error;
}

function collectChildOutput(
  request: EchoRequest,
  scriptPath: string,
  timeoutMs: number,
  maxStdoutBytes: number,
  dataDir: string,
  ffmpegPath: string | undefined,
  signal?: AbortSignal,
  onProgress?: AcousticAlignmentInput['onProgress'],
): Promise<EchoResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(abortError());
      return;
    }

    const child = spawn(process.execPath, [scriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        TMPDIR: process.env.TMPDIR,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        LANG: process.env.LANG ?? 'C.UTF-8',
        LC_ALL: process.env.LC_ALL,
        SystemRoot: process.env.SystemRoot,
        LISTENING_DTW_DIRECTORY: managedEchogardenDirectory(dataDir),
        LISTENING_DTW_FFMPEG: ffmpegPath,
      },
    });

    let stdout = '';
    let stdoutBytes = 0;
    let stderr = '';
    let failure: Error | null = null;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;
    let forceKill: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      if (forceKill) clearTimeout(forceKill);
      signal?.removeEventListener('abort', onAbort);
    };
    const failAndTerminate = (error: Error) => {
      if (failure || settled) return;
      failure = error;
      child.kill('SIGTERM');
      forceKill = setTimeout(() => child.kill('SIGKILL'), 1500);
      forceKill.unref();
    };
    const onAbort = () => failAndTerminate(abortError());
    const publishLogProgress = createProgressReporter(onProgress);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxStdoutBytes) {
        failAndTerminate(new Error('Echogarden returned alignment output above the size limit.'));
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (stderr.length < MAX_ALIGNMENT_STDERR_BYTES) {
        stderr += text.slice(0, MAX_ALIGNMENT_STDERR_BYTES - stderr.length);
      }
      publishLogProgress(chunk);
    });
    child.stdin.on('error', (error) => {
      if (!failure) failAndTerminate(new Error(`Could not send alignment input: ${error.message}`));
    });
    child.on('error', (error) => {
      settled = true;
      cleanup();
      rejectPromise(new Error(`Could not start Echogarden alignment: ${error.message}`));
    });
    child.on('close', (code, childSignal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (failure) {
        rejectPromise(failure);
        return;
      }
      if (code !== 0) {
        const detail = stderr.trim();
        rejectPromise(
          new Error(
            detail
              ? `Echogarden exited with code ${code ?? childSignal}: ${detail}`
              : `Echogarden exited with code ${code ?? childSignal}.`,
          ),
        );
        return;
      }
      try {
        resolvePromise(parseEchoResult(JSON.parse(stdout), request.transcript));
      } catch (error) {
        rejectPromise(
          error instanceof Error ? error : new Error('Echogarden returned invalid JSON.'),
        );
      }
    });

    timeout = setTimeout(
      () => failAndTerminate(new Error(`Echogarden alignment timed out after ${timeoutMs}ms.`)),
      timeoutMs,
    );
    timeout.unref();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin.end(JSON.stringify(request));
  });
}

function validateInput(input: EchogardenAlignmentInput): void {
  if (!input.document.text.trim())
    throw new Error('Cannot acoustically align an empty transcript.');
  if (!input.audioPath.trim())
    throw new Error('An audio WAV path is required for acoustic alignment.');
  if (!Number.isFinite(input.audio.durationMs) || input.audio.durationMs <= 0) {
    throw new Error('A positive source audio duration is required for acoustic alignment.');
  }
  const originalOffsetMs = input.audio.originalOffsetMs ?? 0;
  if (!Number.isFinite(originalOffsetMs) || originalOffsetMs < 0) {
    throw new Error('Audio clip offset must be a non-negative number of milliseconds.');
  }
}

export function createEchogardenAligner(
  options: { dataDir: string } & EchogardenAlignerOptions,
): AcousticAlignerPort {
  const scriptPath = resolve(
    options.scriptPath ?? resolve(process.cwd(), 'scripts/acoustic-align.mjs'),
  );
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? MAX_STDOUT_BYTES;

  return {
    async align(input): Promise<AudioTextAlignmentResult> {
      validateInput(input);
      const transformed = withoutSpeakerHeaders(input.document);
      if (!transformed.text.trim()) {
        throw new Error('No spoken text remains after excluding speaker and location labels.');
      }
      const timeoutMs = input.timeoutMs ?? defaultTimeoutMs;
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('Echogarden timeout must be a positive number of milliseconds.');
      }
      const output = await collectChildOutput(
        {
          audioPath: input.audioPath,
          transcript: transformed.text,
          language: input.audio.language ?? 'en',
        },
        scriptPath,
        timeoutMs,
        maxStdoutBytes,
        options.dataDir,
        options.ffmpegPath?.(),
        input.signal,
        input.onProgress,
      );
      return resultFromEcho(input.document, input.audio, transformed, output);
    },
  };
}
import { managedEchogardenDirectory } from '@listening/platform';
