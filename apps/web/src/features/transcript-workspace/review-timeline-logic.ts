import type { AlignmentCue } from '../../components/audio-alignment-editor';
import type { ResolvedSegmentTiming } from '../../lib/segment-timing';
import { carriedPlaybackRange } from '../../lib/playback-range';
import type { EditableTranscriptSegment } from './review-workspace-types';

/** Samples the actual viewport, excluding the video's exclusive end timestamp. */
export function timelineFrameTimes(
  range: { startMs: number; endMs: number },
  durationMs: number | null,
  count = 6,
): number[] {
  if (durationMs == null || !Number.isFinite(durationMs) || durationMs <= 0 || count < 2) return [];
  const end = Math.min(Math.floor(durationMs) - 1, Math.round(range.endMs) - 1);
  const start = Math.max(0, Math.min(end, Math.round(range.startMs)));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < 0) return [];
  return [
    ...new Set(
      Array.from({ length: count }, (_, index) =>
        Math.round(start + ((end - start) * index) / (count - 1)),
      ),
    ),
  ];
}

export function reviewTimelineCues(
  segments: readonly EditableTranscriptSegment[],
  resolved: ReadonlyMap<string, ResolvedSegmentTiming<EditableTranscriptSegment>>,
): AlignmentCue[] {
  return segments
    .filter((segment) => !segment.source.metadata)
    .map((segment) => {
      const timing = resolved.get(segment.id);
      const startMs = timing?.resolvedStartMs ?? segment.startMs;
      return {
        id: segment.id,
        text: segment.text,
        startMs,
        endMs: segment.endMs,
        excluded: segment.excluded,
        startOrigin: timing?.startOrigin,
        ...carriedPlaybackRange(segment.source, startMs, segment.endMs),
      };
    });
}
