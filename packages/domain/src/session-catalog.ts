import type { AppState, SessionCatalogEntry } from '@listening/contracts';

type SessionCatalogState = Pick<
  AppState,
  'sessions' | 'exerciseVersions' | 'exercises' | 'materials'
>;

export function projectSessionCatalog(
  state: SessionCatalogState,
  attemptCounts: ReadonlyMap<string, number>,
): SessionCatalogEntry[] {
  const versions = new Map(state.exerciseVersions.map((version) => [version.id, version]));
  const exercises = new Map(state.exercises.map((exercise) => [exercise.id, exercise]));
  const materials = new Map(state.materials.map((material) => [material.id, material]));
  return state.sessions
    .map((session) => {
      const exerciseVersion = versions.get(session.exerciseVersionId);
      if (!exerciseVersion) throw new Error(`会话 ${session.id} 缺少关联的练习版本`);
      const exercise = exercises.get(exerciseVersion.exerciseId);
      return {
        session,
        exerciseVersion,
        materialTitle: exercise ? materials.get(exercise.materialId)?.title : undefined,
        completedSegments: attemptCounts.get(session.id) ?? 0,
        totalSegments: exerciseVersion.segmentIds.length,
      };
    })
    .reverse();
}
