import {
  createEmptyState,
  clozeStageIssues,
  type AppState,
  type Exercise,
  type ExerciseVersion,
  type Material,
  type MaterialListItem,
  type MaterialRevision,
  type Segment,
} from '@listening/contracts';
import { expect, it } from 'vitest';
import { projectMaterialCatalog } from '../src/material-catalog.js';

const now = '2026-10-30T00:00:00.000Z';

function material(id: string, overrides: Partial<Material> = {}): Material {
  return {
    id,
    learnerId: 'local',
    title: id,
    source: 'manual',
    sourceItemId: null,
    sourceUrl: null,
    series: null,
    chapter: null,
    narrator: null,
    language: 'en',
    difficulty: null,
    intendedUse: 'unknown',
    mediaId: 'media-' + id,
    durationMs: 5000,
    currentRevisionId: 'revision-' + id,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    ...overrides,
  };
}

function revision(id: string, status: MaterialRevision['status']): MaterialRevision {
  return {
    id,
    materialId: id.replace('revision-', ''),
    revisionNumber: 1,
    parentRevisionId: null,
    version: 1,
    rawText: 'large raw text is not required by the catalog',
    transcriptText: 'large transcript is not required by the catalog',
    correctedText: 'Sentence text',
    transcriptKind: 'provided',
    status,
    createdAt: now,
    publishedAt: null,
    archivedAt: null,
  };
}

function segment(
  id: string,
  revisionId: string,
  ordinal: number,
  overrides: Partial<Segment> = {},
): Segment {
  return {
    id,
    revisionId,
    ordinal,
    text: 'A complete sentence.',
    textStartOffset: 0,
    textEndOffset: 20,
    timeStartMs: 0,
    timeEndMs: 1000,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: now,
    ...overrides,
  };
}

function exercise(id: string, materialId: string, archivedAt: string | null = null): Exercise {
  return { id, learnerId: 'local', materialId, createdAt: now, archivedAt };
}

function version(
  id: string,
  exerciseId: string,
  revisionId: string,
  status: ExerciseVersion['status'],
): ExerciseVersion {
  return {
    id,
    exerciseId,
    versionNumber: 1,
    version: 1,
    materialRevisionId: revisionId,
    title: id,
    mode: 'manual',
    status,
    segmentIds: [],
    blankIds: [],
    generationSettings: {},
    createdAt: now,
    publishedAt: null,
  };
}

function fixture(): AppState {
  const state = createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now });
  const rows = [
    { item: material('unconfirmed'), rev: revision('revision-unconfirmed', 'needs_review') },
    {
      item: material('no-audio', { mediaId: null, durationMs: null }),
      rev: revision('revision-no-audio', 'ready'),
    },
    { item: material('overlap'), rev: revision('revision-overlap', 'ready') },
    { item: material('filtered'), rev: revision('revision-filtered', 'ready') },
    { item: material('archived-exercise'), rev: revision('revision-archived-exercise', 'ready') },
    {
      item: material('old-version', { currentRevisionId: 'revision-old-version-current' }),
      rev: revision('revision-old-version-current', 'ready'),
    },
    {
      item: material('archived-material', { archivedAt: now }),
      rev: revision('revision-archived-material', 'ready'),
    },
  ];
  state.materials.push(...rows.map(({ item }) => item));
  state.materialRevisions.push(...rows.map(({ rev }) => rev));
  state.materialRevisions.push({
    ...revision('revision-old-version-previous', 'ready'),
    materialId: 'old-version',
    revisionNumber: 0,
  });
  state.segments.push(
    segment('unconfirmed-segment', 'revision-unconfirmed', 0),
    segment('no-audio-segment', 'revision-no-audio', 0),
    segment('overlap-a', 'revision-overlap', 0, { timeStartMs: 0, timeEndMs: 3000 }),
    segment('overlap-b', 'revision-overlap', 1, { timeStartMs: 2000, timeEndMs: 4000 }),
    segment('filtered-body', 'revision-filtered', 0),
    segment('filtered-excluded', 'revision-filtered', 1, {
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'unmatched',
      excludedFromExercises: true,
    }),
    segment('filtered-metadata', 'revision-filtered', 2, {
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'unmatched',
      metadata: { key: 'speaker', value: 'Host', ruleId: 'header', ruleVersion: 1 },
    }),
    segment('old-current-segment', 'revision-old-version-current', 0),
    segment('old-previous-segment', 'revision-old-version-previous', 0),
    segment('archived-segment', 'revision-archived-material', 0),
    segment('archived-exercise-segment', 'revision-archived-exercise', 0),
  );
  state.exercises.push(
    exercise('archived-parent-exercise', 'archived-exercise', now),
    exercise('old-revision-exercise', 'old-version'),
  );
  state.exerciseVersions.push(
    version(
      'archived-parent-current-version',
      'archived-parent-exercise',
      'revision-archived-exercise',
      'ready',
    ),
    version(
      'old-revision-published-version',
      'old-revision-exercise',
      'revision-old-version-previous',
      'ready',
    ),
  );
  return state;
}

function readModel(state: AppState) {
  const currentRevisionIds = new Set(
    state.materials.flatMap((item) => (item.currentRevisionId ? [item.currentRevisionId] : [])),
  );
  return {
    materials: state.materials,
    revisions: state.materialRevisions
      .filter((item) => currentRevisionIds.has(item.id))
      .map(({ id, status }) => ({ id, status })),
    segments: state.segments
      .filter((item) => currentRevisionIds.has(item.revisionId))
      .map((item) => ({
        id: item.id,
        revisionId: item.revisionId,
        ordinal: item.ordinal,
        text: item.text,
        timeStartMs: item.timeStartMs,
        timeEndMs: item.timeEndMs,
        alignmentStatus: item.alignmentStatus,
        excludedFromExercises: Boolean(item.excludedFromExercises),
        ...(item.metadata !== undefined ? { metadata: item.metadata } : {}),
      })),
    exercises: state.exercises.map((item) => ({
      id: item.id,
      materialId: item.materialId,
      archivedAt: item.archivedAt,
    })),
    exerciseVersions: state.exerciseVersions.map((item) => ({
      exerciseId: item.exerciseId,
      materialRevisionId: item.materialRevisionId,
      status: item.status,
    })),
  };
}

function legacyMaterialList(state: AppState, searchText?: string): MaterialListItem[] {
  const query = searchText?.trim().toLowerCase();
  const revisions = new Map(state.materialRevisions.map((item) => [item.id, item]));
  const exerciseMaterials = new Map(
    state.exercises.filter((item) => !item.archivedAt).map((item) => [item.id, item.materialId]),
  );
  const versionCounts = new Map<string, number>();
  for (const item of state.exerciseVersions) {
    const materialId = exerciseMaterials.get(item.exerciseId);
    if (materialId && item.status !== 'archived')
      versionCounts.set(materialId, (versionCounts.get(materialId) ?? 0) + 1);
  }
  const unalignedCounts = new Map<string, number>();
  for (const item of state.segments) {
    if (
      !item.excludedFromExercises &&
      !item.metadata &&
      (item.timeStartMs == null ||
        item.timeEndMs == null ||
        item.timeEndMs <= item.timeStartMs ||
        !['manual', 'aligned'].includes(item.alignmentStatus))
    )
      unalignedCounts.set(item.revisionId, (unalignedCounts.get(item.revisionId) ?? 0) + 1);
  }
  return state.materials
    .filter(
      (item) =>
        !item.archivedAt &&
        (!query ||
          [item.title, item.series, item.chapter, item.narrator, item.source]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(query)),
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((item) => {
      const currentRevision = revisions.get(item.currentRevisionId ?? '');
      return {
        ...item,
        workflow: {
          stage:
            !currentRevision ||
            clozeStageIssues(
              item,
              currentRevision,
              state.segments
                .filter((segment) => segment.revisionId === currentRevision.id)
                .sort((left, right) => left.ordinal - right.ordinal),
            ).length
              ? 'transcript'
              : state.exerciseVersions.some(
                    (entry) =>
                      entry.materialRevisionId === currentRevision.id &&
                      entry.status !== 'archived',
                  )
                ? 'overview'
                : 'cloze',
          revisionStatus: currentRevision?.status ?? null,
          exerciseVersionCount: versionCounts.get(item.id) ?? 0,
          hasReadyExercise: state.exerciseVersions.some(
            (version) => version.status === 'ready' && exerciseMaterials.get(version.exerciseId) === item.id,
          ),
          hasAudio: Boolean(item.mediaId),
          unalignedSegmentCount: unalignedCounts.get(item.currentRevisionId ?? '') ?? 0,
        },
      };
    });
}

it('matches the former catalog algorithm for readiness, history and filtering edge cases', () => {
  const state = fixture();
  const catalog = readModel(state);

  expect(projectMaterialCatalog(catalog)).toEqual(legacyMaterialList(state));
  expect(projectMaterialCatalog(catalog, ' OVERLAP ')).toEqual(
    legacyMaterialList(state, ' OVERLAP '),
  );

  const rows = new Map(projectMaterialCatalog(catalog).map((item) => [item.id, item]));
  expect(rows.get('unconfirmed')?.workflow.stage).toBe('transcript');
  expect(rows.get('no-audio')?.workflow.stage).toBe('transcript');
  expect(rows.get('overlap')?.workflow).toMatchObject({
    stage: 'transcript',
    unalignedSegmentCount: 0,
  });
  expect(rows.get('filtered')?.workflow).toMatchObject({
    stage: 'cloze',
    unalignedSegmentCount: 0,
  });
  expect(rows.get('archived-exercise')?.workflow).toMatchObject({
    stage: 'overview',
    exerciseVersionCount: 0,
    hasReadyExercise: false,
  });
  expect(rows.get('old-version')?.workflow).toMatchObject({
    stage: 'cloze',
    exerciseVersionCount: 1,
  });
  expect(rows.has('archived-material')).toBe(false);
});
