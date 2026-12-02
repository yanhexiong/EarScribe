import type { AppState, MaterialRevision } from '@listening/contracts';

/** The first publish pins the revision. Subsequent drafts leave the learning evidence intact. */
export function pinCollectionPublication(
  state: AppState,
  revision: MaterialRevision,
  at: string,
  exerciseVersionId?: string,
): void {
  const library = state.library;
  if (!library) return;
  const updated = new Set<string>();
  for (const entry of library.entries) {
    if (entry.importedMaterialId !== revision.materialId || entry.exerciseVersionId !== null)
      continue;
    if (entry.materialRevisionId === null) {
      entry.materialRevisionId = revision.id;
      updated.add(entry.shelfId);
    }
    if (entry.materialRevisionId === revision.id && exerciseVersionId) {
      entry.exerciseVersionId = exerciseVersionId;
      updated.add(entry.shelfId);
    }
  }
  for (const shelf of library.shelves) {
    if (updated.has(shelf.id)) {
      shelf.updatedAt = at;
      shelf.version++;
    }
  }
}
