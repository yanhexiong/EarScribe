import { carriedPlaybackRange, playbackRange } from './playback-range';

export interface SentenceClipInput {
  startMs: number | null;
  endMs: number | null;
  source: {
    timeStartMs: number | null;
    timeEndMs: number | null;
    playbackStartMs?: number | null;
    playbackEndMs?: number | null;
  };
}

/** Returns the precise sentence range used in practice, with padding only while it is current. */
export function sentenceClip(
  segment: SentenceClipInput,
): { startMs: number; endMs: number } | null {
  return playbackRange({
    timeStartMs: segment.startMs,
    timeEndMs: segment.endMs,
    ...carriedPlaybackRange(segment.source, segment.startMs, segment.endMs),
  });
}
