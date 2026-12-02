import type { Segment, UpdateSegmentInput } from '@listening/contracts';
import { carriedPlaybackRange, withValidPlayback } from '../lib/playback-range';
import { resolveSegmentStarts, type ResolvedSegmentTiming } from '../lib/segment-timing';
import type { EditableTranscriptSegment as EditableSegment } from '../features/transcript-workspace/review-workspace-types';

/** Start times as a save would send them; metadata rows keep exactly what they have. */
export function resolveEditorSegments(
  segments: readonly EditableSegment[],
  material: { mediaId: string | null; durationMs: number | null },
): ResolvedSegmentTiming<EditableSegment>[] {
  const resolved = resolveSegmentStarts([...segments], {
    hasAudio: Boolean(material.mediaId),
    durationMs: material.durationMs ?? null,
  });
  return resolved.map((segment) =>
    segment.source.metadata
      ? {
          ...segment,
          resolvedStartMs: segment.startMs,
          startOrigin: segment.startMs == null ? null : ('explicit' as const),
        }
      : segment,
  ) as ResolvedSegmentTiming<EditableSegment>[];
}

/** The editor's copy of a saved segment. */
export function editableFromSegment(segment: Segment): EditableSegment {
  return {
    id: segment.id,
    text: segment.text,
    startMs: segment.timeStartMs,
    endMs: segment.timeEndMs,
    timingCleared: segment.timingCleared,
    excluded: segment.excludedFromExercises || Boolean(segment.metadata),
    source: segment,
  };
}

/** Whether the editor's sentences differ from the saved revision (translations not included). */
export function segmentsDifferFromSaved(
  resolved: readonly ResolvedSegmentTiming<EditableSegment>[],
  saved: readonly Segment[],
): boolean {
  return (
    resolved.length !== saved.length ||
    resolved.some((segment, index) => {
      const source = saved[index];
      return (
        !source ||
        segment.text !== source.text ||
        segment.resolvedStartMs !== source.timeStartMs ||
        segment.endMs !== source.timeEndMs ||
        segment.excluded !== source.excludedFromExercises ||
        Boolean(segment.timingCleared) !== Boolean(source.timingCleared)
      );
    })
  );
}

function hasValidTimes(
  startMs: number | null | undefined,
  endMs: number | null | undefined,
  durationMs: number | null | undefined,
) {
  return (
    startMs != null &&
    endMs != null &&
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    startMs >= 0 &&
    endMs > startMs &&
    (durationMs == null || (startMs < durationMs && endMs <= durationMs))
  );
}

/** A sentence with valid times whose timing has not been accepted yet. */
export function needsTimingConfirmation(
  segment: ResolvedSegmentTiming<EditableSegment>,
  durationMs: number | null | undefined,
) {
  return (
    !segment.source.metadata &&
    !segment.excluded &&
    hasValidTimes(segment.resolvedStartMs, segment.endMs, durationMs) &&
    segment.source.alignmentStatus !== 'aligned' &&
    segment.source.alignmentStatus !== 'manual'
  );
}

/**
 * The segment list a revision write sends. Edited sentences become `manual`, sentences without
 * usable times go back to review, and automatic playback padding and listening advice are dropped
 * once the text or boundaries they describe change.
 */
export function revisionSegmentInputs(
  resolved: readonly ResolvedSegmentTiming<EditableSegment>[],
  durationMs: number | null | undefined,
  {
    confirmed = new Set<string>(),
    publishAfterSave = false,
    translations = {},
  }: {
    /** Sentences the learner explicitly confirmed with this write. */
    confirmed?: ReadonlySet<string>;
    /** Publishing accepts every sentence that still waits for confirmation. */
    publishAfterSave?: boolean;
    /** Unsaved translation drafts to store atomically with the sentences. */
    translations?: Readonly<Record<string, string>>;
  } = {},
): UpdateSegmentInput[] {
  let offset = 0;
  return withValidPlayback(
    resolved.map((segment) => {
      const isMetadata = Boolean(segment.source.metadata);
      const start = offset;
      offset += segment.text.length;
      const end = offset;
      offset += 1;
      const startMs = isMetadata ? segment.startMs : segment.resolvedStartMs;
      const endMs = segment.endMs;
      const validTimes = !isMetadata && hasValidTimes(startMs, endMs, durationMs);
      const startChanged =
        startMs !== segment.source.timeStartMs &&
        (segment.startOrigin === 'explicit' || segment.source.timeStartMs != null);
      const segmentChanged =
        segment.text !== segment.source.text || startChanged || endMs !== segment.source.timeEndMs;
      const explicitlyConfirmed =
        !isMetadata &&
        (confirmed.has(segment.id) ||
          (publishAfterSave &&
            segment.source.alignmentStatus !== 'aligned' &&
            segment.source.alignmentStatus !== 'manual')) &&
        !segment.excluded &&
        validTimes;
      return {
        id: segment.id,
        text: segment.text,
        textStartOffset: start,
        textEndOffset: end,
        timeStartMs: startMs,
        timeEndMs: endMs,
        ...(isMetadata ? {} : carriedPlaybackRange(segment.source, startMs, endMs)),
        ...(!isMetadata && !segmentChanged && segment.source.alignmentReview
          ? { alignmentReview: segment.source.alignmentReview }
          : {}),
        timingCleared: segment.timingCleared === true && startMs == null && endMs == null,
        alignmentStatus: isMetadata
          ? segment.source.alignmentStatus
          : !validTimes
            ? 'needs_review'
            : explicitlyConfirmed || segmentChanged
              ? 'manual'
              : segment.source.alignmentStatus,
        excludedFromExercises: isMetadata || segment.excluded,
        translationNeedsReview:
          segment.translationNeedsReview ?? segment.source.translationNeedsReview ?? false,
        ...(Object.hasOwn(translations, segment.id)
          ? { translation: translations[segment.id]!.trim() }
          : {}),
        ...(segment.source.metadata
          ? { metadata: { ...segment.source.metadata, value: segment.text } }
          : {}),
      };
    }),
    durationMs ?? null,
  );
}
