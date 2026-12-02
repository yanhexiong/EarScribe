import type { AudioRegion } from '@listening/contracts';

/** Resolve a jump on the original timeline. Explicit keep regions override overlapping skips. */
export function audioSkipTarget(
  regions: readonly AudioRegion[],
  positionMs: number,
  endMs: number,
): number | null {
  if (!Number.isFinite(positionMs) || positionMs < 0 || endMs <= positionMs) return null;
  const valid = regions.filter(
    (r) => Number.isFinite(r.startMs) && Number.isFinite(r.endMs) && r.endMs > r.startMs,
  );
  const keeps = valid.filter((r) => r.action === 'keep');
  if (keeps.some((r) => positionMs >= r.startMs && positionMs < r.endMs)) return null;
  const skips = valid.filter((r) => r.action === 'skip').sort((a, b) => a.startMs - b.startMs);
  let target = positionMs;
  for (const region of skips) {
    if (region.startMs <= target && region.endMs > target) target = region.endMs;
  }
  if (target === positionMs) return null;
  for (const keep of keeps)
    if (keep.startMs > positionMs && keep.startMs < target) target = keep.startMs;
  return Math.min(target, endMs);
}
