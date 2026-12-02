import type { ExerciseStatus } from './exercises.js';
import type { Material, RevisionStatus } from './materials.js';
import type { ClozeReadinessSegment } from './cloze-readiness.js';

/** Normalized fields needed to build a material directory row without loading full state. */
export interface MaterialCatalogReadModel {
  materials: Material[];
  revisions: MaterialCatalogRevision[];
  segments: MaterialCatalogSegment[];
  exercises: MaterialCatalogExercise[];
  exerciseVersions: MaterialCatalogExerciseVersion[];
}

export interface MaterialCatalogRevision {
  id: string;
  status: RevisionStatus;
}

export interface MaterialCatalogSegment extends ClozeReadinessSegment {
  revisionId: string;
  ordinal: number;
}

export interface MaterialCatalogExercise {
  id: string;
  materialId: string;
  archivedAt: string | null;
}

export interface MaterialCatalogExerciseVersion {
  exerciseId: string;
  materialRevisionId: string;
  status: ExerciseStatus;
}
