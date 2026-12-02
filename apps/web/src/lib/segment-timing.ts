export type SegmentStartOrigin = 'explicit' | 'previous' | 'zero' | null;

export interface SegmentTimingInput {
  startMs: number | null;
  endMs: number | null;
  timingCleared?: boolean;
}

export type ResolvedSegmentTiming<T extends SegmentTimingInput> = T & {
  resolvedStartMs: number | null;
  startOrigin: SegmentStartOrigin;
};

export interface ResolveSegmentStartsOptions {
  hasAudio: boolean;
  durationMs: number | null;
}

function isFiniteNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

export function resolveSegmentStarts<T extends SegmentTimingInput>(
  segments: readonly T[],
  { hasAudio, durationMs }: ResolveSegmentStartsOptions,
): Array<ResolvedSegmentTiming<T>> {
  const knownDuration =
    durationMs != null && Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null;
  const resolved: Array<ResolvedSegmentTiming<T>> = [];

  for (const [index, segment] of segments.entries()) {
    if (segment.timingCleared) {
      resolved.push({ ...segment, resolvedStartMs: null, startOrigin: null });
      continue;
    }
    if (segment.startMs != null) {
      resolved.push({ ...segment, resolvedStartMs: segment.startMs, startOrigin: 'explicit' });
      continue;
    }

    if (!hasAudio) {
      resolved.push({ ...segment, resolvedStartMs: null, startOrigin: null });
      continue;
    }

    let candidate: number | null = null;
    let origin: SegmentStartOrigin = null;
    if (index === 0) {
      candidate = 0;
      origin = 'zero';
    } else {
      const previous = segments[index - 1];
      const previousEnd = previous?.endMs;
      const previousStart = resolved[index - 1]?.resolvedStartMs;
      const endIsWithinDuration =
        previousEnd != null &&
        isFiniteNonNegative(previousEnd) &&
        previousEnd > 0 &&
        (knownDuration == null || previousEnd <= knownDuration);
      const previousRangeIsValid =
        previousStart == null ||
        (isFiniteNonNegative(previousStart) && previousEnd != null && previousEnd > previousStart);

      if (endIsWithinDuration && previousRangeIsValid) {
        candidate = previousEnd;
        origin = 'previous';
      }
    }

    const candidateFitsAudio =
      candidate != null &&
      isFiniteNonNegative(candidate) &&
      (knownDuration == null || candidate < knownDuration);
    const candidatePrecedesExistingEnd =
      segment.endMs == null ||
      (Number.isFinite(segment.endMs) && candidate != null && candidate < segment.endMs);

    if (!candidateFitsAudio || !candidatePrecedesExistingEnd) {
      resolved.push({ ...segment, resolvedStartMs: null, startOrigin: null });
      continue;
    }

    resolved.push({ ...segment, resolvedStartMs: candidate, startOrigin: origin });
  }

  return resolved;
}
