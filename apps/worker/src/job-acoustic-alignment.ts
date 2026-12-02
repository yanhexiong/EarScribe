import { unlink } from 'node:fs/promises';
import type { StoredMedia } from '@listening/runtime';
import type {
  AcousticAlignerPort,
  AcousticAlignmentProgress,
  AudioTextAlignmentResult,
  ParsedDocument,
} from '@listening/materials';
import { ensureCtcAudioCache } from './ctc-audio-cache.js';

const PARTIAL_ALIGNMENT_CONTEXT_MS = 200;

type Jobs = { assertActive(jobId: string, runId?: string): void };
type ClipAudio = (
  dir: string,
  media: StoredMedia,
  startMs: number,
  endMs: number,
  format: 'wav',
  signal?: AbortSignal,
) => Promise<{ path: string; offsetMs: number }>;

export async function runJobAcousticAlignment(input: {
  dataDir: string;
  jobId: string;
  runId?: string;
  jobs: Jobs;
  media: StoredMedia;
  startMs: number;
  endMs: number;
  document: ParsedDocument;
  aligner: AcousticAlignerPort;
  clipAudio: ClipAudio;
  onStage: (key: string, event: AcousticAlignmentProgress) => void;
}): Promise<AudioTextAlignmentResult> {
  const controller = new AbortController();
  const cancellation = setInterval(() => {
    try {
      input.jobs.assertActive(input.jobId, input.runId);
    } catch {
      controller.abort();
    }
  }, 250);
  let clipPath: string | undefined;
  let temporaryFullTrackPath: string | undefined;
  let internalIndex = 0;
  const internalStages = new Map<string, string>();
  try {
    input.jobs.assertActive(input.jobId, input.runId);
    const fullTrack = input.aligner.prepareEmissions
      ? await ensureCtcAudioCache(input.dataDir, input.media, input.clipAudio, controller.signal)
      : undefined;
    const fullTrackPath = fullTrack?.path;
    if (fullTrack?.temporary) temporaryFullTrackPath = fullTrack.path;
    const startMs = Math.max(0, Math.min(input.startMs, input.media.durationMs));
    const endMs = Math.max(startMs, Math.min(input.endMs, input.media.durationMs));
    const emissionStartMs = fullTrackPath
      ? Math.max(0, startMs - PARTIAL_ALIGNMENT_CONTEXT_MS)
      : startMs;
    const emissionEndMs = fullTrackPath
      ? Math.min(input.media.durationMs, endMs + PARTIAL_ALIGNMENT_CONTEXT_MS)
      : endMs;
    const coversTrack = Boolean(fullTrackPath && startMs === 0 && endMs >= input.media.durationMs);
    const audioPath =
      fullTrackPath && coversTrack
        ? fullTrackPath
        : (clipPath = (
            await input.clipAudio(
              input.dataDir,
              input.media,
              emissionStartMs,
              emissionEndMs,
              'wav',
              controller.signal,
            )
          ).path);
    input.jobs.assertActive(input.jobId, input.runId);
    return await input.aligner.align({
      document: input.document,
      audioPath,
      ...(fullTrackPath
        ? {
            emissionsAudioPath: fullTrackPath,
            emissionRangeMs: { startMs: emissionStartMs, endMs: emissionEndMs },
          }
        : {}),
      audio: {
        mediaId: input.media.id,
        durationMs: input.media.durationMs,
        originalOffsetMs: coversTrack ? 0 : emissionStartMs,
      },
      signal: controller.signal,
      onProgress: (event) => {
        let key = internalStages.get(event.label);
        if (event.status === 'running' || !key) {
          key = `acoustic-internal-${++internalIndex}`;
          internalStages.set(event.label, key);
        }
        input.onStage(key, event);
      },
    });
  } finally {
    clearInterval(cancellation);
    if (clipPath) await unlink(clipPath).catch(() => {});
    if (temporaryFullTrackPath) await unlink(temporaryFullTrackPath).catch(() => {});
  }
}
