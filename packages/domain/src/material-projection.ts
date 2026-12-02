import type { AppState, MaterialDetail } from '@listening/contracts';
import { notFound } from './errors.js';

export function projectMaterialDetail(state: AppState, materialId: string): MaterialDetail {
  const material = state.materials.find((entry) => entry.id === materialId);
  if (!material || material.archivedAt) return notFound('material', materialId);

  const revisionsById = new Map(state.materialRevisions.map((revision) => [revision.id, revision]));
  const revision = material.currentRevisionId
    ? (revisionsById.get(material.currentRevisionId) ?? null)
    : null;
  const segments = revision
    ? state.segments
        .filter((segment) => segment.revisionId === revision.id)
        .sort((left, right) => left.ordinal - right.ordinal)
    : [];

  const versionsByExercise = new Map<string, AppState['exerciseVersions']>();
  for (const version of state.exerciseVersions) {
    const versions = versionsByExercise.get(version.exerciseId) ?? [];
    versions.push(version);
    versionsByExercise.set(version.exerciseId, versions);
  }

  const exercises = state.exercises
    .filter((exercise) => exercise.materialId === material.id)
    .map((exercise) => ({
      exercise,
      versions: (versionsByExercise.get(exercise.id) ?? []).sort(
        (left, right) => right.versionNumber - left.versionNumber,
      ),
    }));

  return { material, revision, segments, exercises };
}
