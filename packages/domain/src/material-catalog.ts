import type { MaterialCatalogReadModel, MaterialListItem } from '@listening/contracts';
import { clozeStageIssues } from '@listening/contracts';

export function projectMaterialCatalog(
  catalog: MaterialCatalogReadModel,
  searchText?: string,
): MaterialListItem[] {
  const query = searchText?.trim().toLowerCase();
  const revisionsById = new Map(catalog.revisions.map((revision) => [revision.id, revision]));
  const exerciseMaterials = new Map(
    catalog.exercises
      .filter((exercise) => !exercise.archivedAt)
      .map((exercise) => [exercise.id, exercise.materialId]),
  );
  const versionCounts = new Map<string, number>();
  const readyExerciseMaterials = new Set<string>();
  for (const version of catalog.exerciseVersions) {
    const materialId = exerciseMaterials.get(version.exerciseId);
    if (!materialId || version.status === 'archived') continue;
    versionCounts.set(materialId, (versionCounts.get(materialId) ?? 0) + 1);
    if (version.status === 'ready') readyExerciseMaterials.add(materialId);
  }

  const segmentsByRevision = new Map<string, typeof catalog.segments>();
  const unalignedCounts = new Map<string, number>();
  for (const segment of catalog.segments) {
    const segments = segmentsByRevision.get(segment.revisionId) ?? [];
    segments.push(segment);
    segmentsByRevision.set(segment.revisionId, segments);
    if (
      !segment.excludedFromExercises &&
      !segment.metadata &&
      (segment.timeStartMs === null ||
        segment.timeEndMs === null ||
        segment.timeEndMs <= segment.timeStartMs ||
        !['manual', 'aligned'].includes(segment.alignmentStatus))
    )
      unalignedCounts.set(segment.revisionId, (unalignedCounts.get(segment.revisionId) ?? 0) + 1);
  }
  const nonArchivedVersionRevisions = new Set(
    catalog.exerciseVersions
      .filter((version) => version.status !== 'archived')
      .map((version) => version.materialRevisionId),
  );

  return catalog.materials
    .filter(
      (material) =>
        !material.archivedAt &&
        (!query ||
          [material.title, material.series, material.chapter, material.narrator, material.source]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(query)),
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((material) => {
      const revision = material.currentRevisionId
        ? revisionsById.get(material.currentRevisionId)
        : undefined;
      const revisionSegments = revision
        ? [...(segmentsByRevision.get(revision.id) ?? [])].sort(
            (left, right) => left.ordinal - right.ordinal,
          )
        : [];
      const exerciseVersionCount = versionCounts.get(material.id) ?? 0;
      const hasReadinessIssues =
        !revision || clozeStageIssues(material, revision, revisionSegments).length > 0;
      const hasCurrentExerciseVersion =
        revision !== undefined && nonArchivedVersionRevisions.has(revision.id);

      return {
        ...material,
        workflow: {
          stage: hasReadinessIssues
            ? 'transcript'
            : hasCurrentExerciseVersion
              ? 'overview'
              : 'cloze',
          revisionStatus: revision?.status ?? null,
          exerciseVersionCount,
          hasReadyExercise: readyExerciseMaterials.has(material.id),
          hasAudio: Boolean(material.mediaId),
          unalignedSegmentCount: unalignedCounts.get(material.currentRevisionId ?? '') ?? 0,
        },
      };
    });
}
