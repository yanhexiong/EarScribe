interface Timed {
  timeStartMs: number | null;
  timeEndMs: number | null;
  playbackStartMs?: number | null;
  playbackEndMs?: number | null;
}

/** The range a learner hears for one sentence: the saved playback range (which may extend past
 * the editor boundaries to avoid clipped words) when present, otherwise the editor range. */
export function playbackRange(segment: Timed): { startMs: number; endMs: number } | null {
  const { playbackStartMs: ps, playbackEndMs: pe, timeStartMs: start, timeEndMs: end } = segment;
  if (ps != null && pe != null && pe > ps) return { startMs: ps, endMs: pe };
  if (start != null && end != null && end > start) return { startMs: start, endMs: end };
  return null;
}

/** Continuous range covering several sentences, from the first audible start to the last end. */
export function unitPlaybackRange(segments: readonly Timed[]) {
  const ranges = segments.map(playbackRange).filter((range) => range !== null);
  if (!ranges.length) return null;
  return {
    startMs: Math.min(...ranges.map((range) => range.startMs)),
    endMs: Math.max(...ranges.map((range) => range.endMs)),
  };
}

/** A saved playback range only belongs to the editor boundaries it was computed for; once the
 * learner moves either boundary, playback falls back to the edited range until re-alignment. */
export function carriedPlaybackRange(
  source: Timed,
  startMs: number | null,
  endMs: number | null,
): { playbackStartMs: number; playbackEndMs: number } | Record<string, never> {
  return source.playbackStartMs != null &&
    source.playbackEndMs != null &&
    startMs != null &&
    endMs != null &&
    startMs === source.timeStartMs &&
    endMs === source.timeEndMs
    ? { playbackStartMs: source.playbackStartMs, playbackEndMs: source.playbackEndMs }
    : {};
}

/** Drop carried playback ranges the server would reject: a range must contain the editor range,
 * stay inside the media and overlap a neighbouring sentence's audio by at most 250 ms. Dropping
 * only shrinks ranges, so one forward pass cannot create a new conflict. */
export function withValidPlayback<T extends Timed & { timingCleared?: boolean }>(
  segments: readonly T[],
  durationMs: number | null,
): T[] {
  const result = segments.map((segment) => {
    const { playbackStartMs: ps, playbackEndMs: pe, timeStartMs: start, timeEndMs: end } = segment;
    if (ps == null && pe == null) return segment;
    const valid =
      ps != null &&
      pe != null &&
      start != null &&
      end != null &&
      !segment.timingCleared &&
      ps <= start &&
      pe >= end &&
      pe > ps &&
      (durationMs == null || pe <= durationMs);
    return valid ? segment : withoutPlayback(segment);
  });
  for (let index = 1; index < result.length; index++) {
    const overlap = () =>
      (result[index - 1]!.playbackEndMs ?? result[index - 1]!.timeEndMs ?? 0) -
      (result[index]!.playbackStartMs ?? result[index]!.timeStartMs ?? Infinity);
    if (overlap() > 250) result[index] = withoutPlayback(result[index]!);
    if (overlap() > 250) result[index - 1] = withoutPlayback(result[index - 1]!);
  }
  return result;
}

function withoutPlayback<T extends Timed>(segment: T): T {
  const { playbackStartMs: _start, playbackEndMs: _end, ...rest } = segment;
  return rest as T;
}
