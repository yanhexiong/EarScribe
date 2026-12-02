import type { EditableTranscriptSegment } from './review-workspace-types';
import { patchTranscriptSegment } from './review-logic';

/**
 * Manual timing, as in subtitle software. `hold`: press the key when the sentence starts and
 * release it when it ends. `tap`: press at each sentence start; the press also ends the sentence
 * timed before it, so speech runs on without gaps until K marks a pause.
 */
export type TimingMode = 'hold' | 'tap';

export interface TimingPreferences {
  mode: TimingMode;
  /** Subtracted from every key press: people press a little after they hear the start. */
  latencyMs: number;
}

/** Shorter than this is a slip of the finger, not a sentence. */
export const MIN_TIMED_MS = 200;
export const LATENCY_CHOICES = [0, 100, 200, 300] as const;
const STORAGE_KEY = 'listening.review-timing';
const DEFAULT_PREFERENCES: TimingPreferences = { mode: 'hold', latencyMs: 200 };

export function readTimingPreferences(): TimingPreferences {
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown;
    if (!value || typeof value !== 'object') return DEFAULT_PREFERENCES;
    const mode = Reflect.get(value, 'mode');
    const latencyMs = Reflect.get(value, 'latencyMs');
    return {
      mode: mode === 'tap' ? 'tap' : 'hold',
      latencyMs: (LATENCY_CHOICES as readonly unknown[]).includes(latencyMs)
        ? (latencyMs as number)
        : DEFAULT_PREFERENCES.latencyMs,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function writeTimingPreferences(preferences: TimingPreferences) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // A private window keeps the defaults; timing itself still works.
  }
}

/** The sentences that get times, in order: excluded and metadata rows are skipped. */
export function timingOrder(segments: readonly EditableTranscriptSegment[]): string[] {
  return segments
    .filter((segment) => !segment.excluded && !segment.source.metadata)
    .map((segment) => segment.id);
}

/** Hold mode: one press covers the sentence. */
export function applyHoldTiming(
  segments: readonly EditableTranscriptSegment[],
  id: string,
  startMs: number,
  releasedMs: number,
  durationMs: number | null,
): EditableTranscriptSegment[] {
  const endMs = clampEnd(Math.max(releasedMs, startMs + MIN_TIMED_MS), durationMs);
  return patchTranscriptSegment(segments, id, { startMs, endMs, timingCleared: false });
}

/**
 * Tap mode: the sentence starts here and the previously tapped one ends here. The current end is
 * kept only when it still lies after the new start; otherwise the next tap (or K) sets it.
 */
export function applyTapTiming(
  segments: readonly EditableTranscriptSegment[],
  id: string,
  atMs: number,
  previousId: string | null,
): EditableTranscriptSegment[] {
  const current = segments.find((segment) => segment.id === id);
  if (!current) return [...segments];
  let next = patchTranscriptSegment(segments, id, {
    startMs: atMs,
    endMs: current.endMs != null && current.endMs >= atMs + MIN_TIMED_MS ? current.endMs : null,
    timingCleared: false,
  });
  const previous = previousId ? next.find((segment) => segment.id === previousId) : undefined;
  if (previous && previousId !== id && previous.startMs != null && atMs > previous.startMs)
    next = patchTranscriptSegment(next, previous.id, { endMs: atMs });
  return next;
}

/** K in tap mode: the sentence ends here and a pause follows. Null when it would end too early. */
export function applyTapEnd(
  segments: readonly EditableTranscriptSegment[],
  id: string,
  atMs: number,
  durationMs: number | null,
): EditableTranscriptSegment[] | null {
  const segment = segments.find((candidate) => candidate.id === id);
  if (!segment || segment.startMs == null || atMs < segment.startMs + MIN_TIMED_MS) return null;
  return patchTranscriptSegment(segments, id, { endMs: clampEnd(atMs, durationMs) });
}

function clampEnd(endMs: number, durationMs: number | null) {
  return durationMs == null ? endMs : Math.min(endMs, durationMs);
}
