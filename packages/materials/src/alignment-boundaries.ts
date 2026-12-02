/** Expand playback boundaries into available silence, never across adjacent segment midpoints. */
export function protectAlignmentBoundaries(
  ranges: Array<{ startMs: number; endMs: number }>,
  durationMs: number,
  padding: { startMs: number; endMs: number },
): Array<{ startMs: number; endMs: number; overlap: boolean }> {
  if (
    !Number.isFinite(durationMs) ||
    durationMs <= 0 ||
    [padding.startMs, padding.endMs].some((n) => !Number.isFinite(n) || n < 0 || n > 500)
  )
    throw new Error('Invalid alignment boundary protection settings');
  if (
    ranges.some(
      (r) =>
        !Number.isFinite(r.startMs) ||
        !Number.isFinite(r.endMs) ||
        r.startMs < 0 ||
        r.endMs <= r.startMs ||
        r.endMs > durationMs,
    )
  )
    throw new Error('Invalid alignment range');
  return ranges.map((range, i) => {
    const previous = ranges[i - 1],
      next = ranges[i + 1];
    const overlap = Boolean(
      (previous && previous.endMs > range.startMs) || (next && range.endMs > next.startMs),
    );
    // An already overlapping/inverted alignment needs review, not an invented midpoint cut.
    if (overlap) return { ...range, overlap };
    const lower = previous ? Math.ceil((previous.endMs + range.startMs) / 2) : 0;
    const upper = next ? Math.floor((range.endMs + next.startMs) / 2) : durationMs;
    return {
      startMs: Math.max(lower, range.startMs - padding.startMs),
      endMs: Math.min(upper, range.endMs + padding.endMs),
      overlap: false,
    };
  });
}

/** Subtitle timing is an anchor, not ground truth: reject gross DTW drift instead of silently adopting it. */
export function acousticRangeFitsSubtitle(
  candidate: { startMs: number; endMs: number },
  subtitle: { startMs: number; endMs: number },
  maxDriftMs = 1500,
): boolean {
  return (
    Math.abs(candidate.startMs - subtitle.startMs) <= maxDriftMs &&
    Math.abs(candidate.endMs - subtitle.endMs) <= maxDriftMs &&
    candidate.startMs < subtitle.endMs &&
    candidate.endMs > subtitle.startMs
  );
}

/** Keep editor ranges separate from playback. Never trim a valid word boundary
 * merely because the next sentence touches it. Shared playback is capped at 250ms.
 * Intrinsically conflicting acoustic ranges cannot meet that cap without cutting
 * words: expose no derived playback range for those sentences and require review.
 */
export function deriveSegmentTimings(
  ranges: Array<{ startMs: number; endMs: number }>,
  durationMs: number,
  padding: { startMs: number; endMs: number },
) {
  // Reuse existing validation, not its midpoint-limited padding.
  protectAlignmentBoundaries(ranges, durationMs, { startMs: 0, endMs: 0 });
  ranges = ranges.map((r) => ({ startMs: Math.floor(r.startMs), endMs: Math.ceil(r.endMs) }));
  if (durationMs < ranges.length) throw new Error('Audio cannot hold the editor intervals');
  if ([padding.startMs, padding.endMs].some((n) => !Number.isInteger(n) || n < 0 || n > 500))
    throw new Error('Invalid playback padding');
  const conflicts = new Set<number>();
  ranges.forEach((r, i) => {
    const next = ranges[i + 1];
    if (
      next &&
      (r.endMs - next.startMs > 250 || r.startMs >= next.startMs || r.endMs >= next.endMs)
    ) {
      conflicts.add(i);
      conflicts.add(i + 1);
    }
  });
  const separators = [0];
  for (let i = 1; i < ranges.length; i++)
    separators.push(
      Math.min(
        durationMs - (ranges.length - i),
        Math.max(
          separators[i - 1]! + 1,
          Math.round((ranges[i - 1]!.endMs + ranges[i]!.startMs) / 2),
        ),
      ),
    );
  separators.push(durationMs);
  const result = ranges.map((r, i) => {
    let timeStartMs = Math.max(Math.round(r.startMs), separators[i]!);
    let timeEndMs = Math.min(Math.round(r.endMs), separators[i + 1]!);
    if (timeEndMs <= timeStartMs) {
      timeStartMs = separators[i]!;
      timeEndMs = separators[i + 1]!;
      conflicts.add(i);
    }
    return {
      timeStartMs,
      timeEndMs,
      playbackStartMs: conflicts.has(i)
        ? null
        : Math.max(0, Math.floor(r.startMs - padding.startMs)),
      playbackEndMs: conflicts.has(i)
        ? null
        : Math.min(durationMs, Math.ceil(r.endMs + padding.endMs)),
      needsReview: conflicts.has(i),
    };
  });
  for (let i = 0; i + 1 < result.length; i++) {
    const left = result[i]!,
      right = result[i + 1]!;
    const excess =
      (left.playbackEndMs ?? left.timeEndMs) - (right.playbackStartMs ?? right.timeStartMs) - 250;
    if (excess <= 0) continue;
    const leftPad =
      left.playbackEndMs == null ? 0 : Math.max(0, left.playbackEndMs - ranges[i]!.endMs);
    const rightPad =
      right.playbackStartMs == null
        ? 0
        : Math.max(0, ranges[i + 1]!.startMs - right.playbackStartMs);
    if (leftPad + rightPad >= excess) {
      const trimLeft = Math.min(leftPad, Math.ceil((excess * leftPad) / (leftPad + rightPad)));
      if (left.playbackEndMs != null) left.playbackEndMs -= trimLeft;
      if (right.playbackStartMs != null) right.playbackStartMs += excess - trimLeft;
    } else {
      left.playbackStartMs = left.playbackEndMs = null;
      right.playbackStartMs = right.playbackEndMs = null;
      left.needsReview = right.needsReview = true;
    }
  }
  return result;
}
