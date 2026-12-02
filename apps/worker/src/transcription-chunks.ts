export interface QuietPause {
  startMs: number;
  endMs: number;
}

export interface TranscriptionChunkPlanInput {
  startMs: number;
  endMs: number;
  pauses?: QuietPause[];
  chunkSeconds?: number;
}

export interface ChunkBoundary {
  atMs: number;
  kind: 'pause' | 'duration';
  pause?: QuietPause;
}

export interface TranscriptionChunk {
  index: number;
  /** The non-overlapping portion assigned to this ASR request. */
  coreStartMs: number;
  coreEndMs: number;
  /** The actual audio clip, including up to five seconds of context on either side. */
  startMs: number;
  endMs: number;
  boundaryAfter: ChunkBoundary | null;
}

const CONTEXT_MS = 5_000;
const PAUSE_LOOKBACK_MS = 15_000;

function usablePauses(pauses: QuietPause[] | undefined): QuietPause[] {
  return (pauses ?? []).filter(
    (pause) =>
      Number.isSafeInteger(pause.startMs) &&
      Number.isSafeInteger(pause.endMs) &&
      pause.startMs >= 0 &&
      pause.endMs > pause.startMs,
  );
}

function preferredPause(
  pauses: QuietPause[],
  currentCoreStartMs: number,
  targetMs: number,
): QuietPause | undefined {
  return pauses
    .map((pause) => ({ pause, midpointMs: Math.round((pause.startMs + pause.endMs) / 2) }))
    .filter(
      ({ midpointMs }) =>
        midpointMs > currentCoreStartMs &&
        midpointMs <= targetMs &&
        targetMs - midpointMs <= PAUSE_LOOKBACK_MS,
    )
    .sort((left, right) => right.midpointMs - left.midpointMs)[0]?.pause;
}

/** Plans <=120 second ASR clips while assigning every source millisecond to one core chunk. */
export function planTranscriptionChunks(input: TranscriptionChunkPlanInput): TranscriptionChunk[] {
  const { startMs, endMs } = input;
  const chunkSeconds = input.chunkSeconds ?? 120;
  if (!Number.isSafeInteger(chunkSeconds) || chunkSeconds < 30 || chunkSeconds > 120)
    throw new Error('语音转写分段长度需在30至120秒之间');
  const maxClipMs = chunkSeconds * 1000;
  const coreTargetMs = maxClipMs - CONTEXT_MS * 2;
  if (
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    startMs < 0 ||
    endMs <= startMs
  )
    throw new Error('转写音频范围必须是有效的非负毫秒区间');

  const pauses = usablePauses(input.pauses);
  const boundaries: Array<{ atMs: number; after: ChunkBoundary | null }> = [
    { atMs: startMs, after: null },
  ];
  let currentCoreStartMs = startMs;

  while (endMs - Math.max(startMs, currentCoreStartMs - CONTEXT_MS) > maxClipMs) {
    const targetMs = currentCoreStartMs + coreTargetMs;
    const pause = preferredPause(pauses, currentCoreStartMs, targetMs);
    const nextCoreEndMs = pause ? Math.round((pause.startMs + pause.endMs) / 2) : targetMs;
    const boundary: ChunkBoundary = pause
      ? { atMs: nextCoreEndMs, kind: 'pause', pause }
      : { atMs: nextCoreEndMs, kind: 'duration' };

    boundaries[boundaries.length - 1]!.after = boundary;
    boundaries.push({ atMs: nextCoreEndMs, after: null });
    currentCoreStartMs = nextCoreEndMs;
  }
  boundaries.push({ atMs: endMs, after: null });

  return boundaries.slice(0, -1).map((start, index) => {
    const coreStartMs = start.atMs;
    const coreEndMs = boundaries[index + 1]!.atMs;
    const clipStartMs = Math.max(startMs, coreStartMs - CONTEXT_MS);
    const clipEndMs = Math.min(endMs, coreEndMs + CONTEXT_MS);
    if (clipEndMs - clipStartMs > maxClipMs)
      throw new Error(`转写音频分块超过 ${chunkSeconds} 秒上限`);
    return {
      index,
      coreStartMs,
      coreEndMs,
      startMs: clipStartMs,
      endMs: clipEndMs,
      boundaryAfter: start.after,
    };
  });
}
