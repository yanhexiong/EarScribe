import type { MaterialDetail, Segment } from '@listening/contracts';
import type { EditableTranscriptSegment as EditableSegment } from '../features/transcript-workspace/review-workspace-types';
import { editableFromSegment } from './revision-segment-inputs';

/** The fields a learner edits; anything else on the editor copy is derived. */
export function sameEditableContent(left: EditableSegment, right: EditableSegment): boolean {
  return (
    left.text === right.text &&
    left.startMs === right.startMs &&
    left.endMs === right.endMs &&
    left.excluded === right.excluded &&
    Boolean(left.timingCleared) === Boolean(right.timingCleared) &&
    (left.translationDraft ?? null) === (right.translationDraft ?? null) &&
    (left.translationNeedsReview ?? null) === (right.translationNeedsReview ?? null)
  );
}

/**
 * Folds an autosave result into the editor without losing what the learner did while it was in
 * flight. Sentences untouched since the request take the server copy (which may have moved
 * Chinese out of the source); sentences edited meanwhile keep the edit on top of the new saved
 * base. `idMap` renames sentences when the first autosave forked a working draft.
 */
export function mergeAutosavedSegments(
  current: readonly EditableSegment[],
  sent: readonly EditableSegment[],
  saved: readonly Segment[],
  idMap: Readonly<Record<string, string>> = {},
): EditableSegment[] {
  if (current === sent) return saved.map(editableFromSegment);
  const savedById = new Map(saved.map((segment) => [segment.id, segment]));
  const sentById = new Map(sent.map((segment) => [segment.id, segment]));
  return current.flatMap((segment) => {
    const id = idMap[segment.id] ?? segment.id;
    const before = sentById.get(segment.id);
    const untouched = before !== undefined && sameEditableContent(segment, before);
    const server = savedById.get(id);
    if (server)
      return [untouched ? editableFromSegment(server) : { ...segment, id, source: server }];
    // Sent but gone: the server removed it (a source line that was only Chinese).
    if (untouched) return [];
    return [{ ...segment, id }];
  });
}

/** The first autosave of a published or exercise-linked revision forks a working draft. */
export function autosaveForks(detail: MaterialDetail): boolean {
  const revision = detail.revision;
  if (!revision) return false;
  return (
    revision.status === 'ready' ||
    detail.exercises.some((entry) =>
      entry.versions.some((version) => version.materialRevisionId === revision.id),
    )
  );
}

/** A 409 body: the version to refresh from, and the working draft if one already exists. */
export function autosaveConflict(details: unknown): {
  currentVersion?: number;
  workingRevisionId?: string;
} {
  if (!details || typeof details !== 'object') return {};
  const currentVersion = Reflect.get(details, 'currentVersion');
  const workingRevisionId = Reflect.get(details, 'workingRevisionId');
  return {
    ...(typeof currentVersion === 'number' ? { currentVersion } : {}),
    ...(typeof workingRevisionId === 'string' ? { workingRevisionId } : {}),
  };
}
