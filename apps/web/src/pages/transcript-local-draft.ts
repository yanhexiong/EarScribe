import type { MaterialDetail, Segment } from '@listening/contracts';
import type { EditableTranscriptSegment as EditableSegment } from '../features/transcript-workspace/review-workspace-types';

/**
 * A copy of the editor's unsaved sentences in this browser. Autosave waits for a pause and needs
 * the network; closing the tab, a crash or a dropped connection in that window would otherwise
 * lose the last edits (a stretch of manual timing, a typed correction). Translations are not
 * kept here: they save row by row on their own.
 */
export interface LocalTranscriptDraft {
  materialId: string;
  revisionId: string;
  /** The revision version the edits were made on. */
  baseVersion: number;
  savedAt: number;
  segments: EditableSegment[];
}

export type LocalDraftRecovery =
  | { kind: 'none' }
  /** Nothing in the copy differs from the server: it was saved after all. */
  | { kind: 'discard' }
  /** Unsaved edits on exactly the revision the server still has. */
  | { kind: 'restore'; draft: LocalTranscriptDraft; changed: number }
  /** The revision changed since (another window, a task); the learner decides. */
  | { kind: 'conflict'; draft: LocalTranscriptDraft; changed: number };

const PREFIX = 'listening.unsaved-transcript.';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const keyFor = (materialId: string) => PREFIX + materialId;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function stored(segment: EditableSegment): EditableSegment {
  const copy = { ...segment };
  delete copy.translationDraft;
  return copy;
}

function isDraft(value: unknown): value is LocalTranscriptDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<LocalTranscriptDraft>;
  return (
    typeof draft.materialId === 'string' &&
    typeof draft.revisionId === 'string' &&
    typeof draft.baseVersion === 'number' &&
    typeof draft.savedAt === 'number' &&
    Array.isArray(draft.segments) &&
    draft.segments.every(
      (segment) =>
        segment &&
        typeof segment.id === 'string' &&
        typeof segment.text === 'string' &&
        typeof segment.source === 'object' &&
        segment.source !== null,
    )
  );
}

export function readLocalDraft(materialId: string, now = Date.now()): LocalTranscriptDraft | null {
  const store = storage();
  try {
    const value = JSON.parse(store?.getItem(keyFor(materialId)) ?? 'null') as unknown;
    if (!isDraft(value) || value.materialId !== materialId) return null;
    if (now - value.savedAt > MAX_AGE_MS) {
      store?.removeItem(keyFor(materialId));
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

/** Best effort: a full store first gives up other materials' copies, oldest first. */
export function writeLocalDraft(draft: LocalTranscriptDraft): boolean {
  const store = storage();
  if (!store) return false;
  const value = JSON.stringify({ ...draft, segments: draft.segments.map(stored) });
  try {
    store.setItem(keyFor(draft.materialId), value);
    return true;
  } catch {
    const keys = Array.from({ length: store.length }, (_, index) => store.key(index) ?? '');
    const others = keys
      .filter((key) => key.startsWith(PREFIX) && key !== keyFor(draft.materialId))
      .map((key) => ({ key, savedAt: readLocalDraft(key.slice(PREFIX.length))?.savedAt ?? 0 }))
      .sort((left, right) => left.savedAt - right.savedAt);
    for (const { key } of others) {
      try {
        store.removeItem(key);
        store.setItem(keyFor(draft.materialId), value);
        return true;
      } catch {
        // Still full: give up the next one.
      }
    }
    return false;
  }
}

export function clearLocalDraft(materialId: string) {
  try {
    storage()?.removeItem(keyFor(materialId));
  } catch {
    // Nothing to clear without storage.
  }
}

/**
 * Sentences whose text, times or exclusion differ. Matched by content, not id: a save made
 * elsewhere (another window, a task) may have given every sentence a new id. Times are the ones
 * the learner set; a start the editor derives (0 for the first line) is not an edit.
 */
export function countChangedSentences(
  draft: readonly EditableSegment[],
  saved: readonly Segment[],
): number {
  const unmatched = new Map<string, number>();
  for (const segment of saved) {
    const key = JSON.stringify([
      segment.text,
      segment.timeStartMs,
      segment.timeEndMs,
      segment.excludedFromExercises,
      Boolean(segment.timingCleared),
    ]);
    unmatched.set(key, (unmatched.get(key) ?? 0) + 1);
  }
  let added = 0;
  for (const segment of draft) {
    const key = JSON.stringify([
      segment.text,
      segment.startMs,
      segment.endMs,
      segment.excluded,
      Boolean(segment.timingCleared),
    ]);
    const left = unmatched.get(key) ?? 0;
    if (left) unmatched.set(key, left - 1);
    else added += 1;
  }
  const removed = [...unmatched.values()].reduce((sum, count) => sum + count, 0);
  // An edited sentence is one unmatched on each side; a split or a deletion shows on one side.
  return Math.max(added, removed);
}

/** What to do with this browser's copy when a revision opens. */
export function localDraftRecovery(
  draft: LocalTranscriptDraft | null,
  detail: MaterialDetail,
): LocalDraftRecovery {
  const revision = detail.revision;
  if (!draft || !revision || draft.revisionId !== revision.id) return { kind: 'none' };
  const changed = countChangedSentences(draft.segments, detail.segments);
  if (!changed) return { kind: 'discard' };
  return draft.baseVersion === revision.version
    ? { kind: 'restore', draft, changed }
    : { kind: 'conflict', draft, changed };
}
