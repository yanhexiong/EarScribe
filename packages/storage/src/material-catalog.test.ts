import {
  createEmptyState,
  type AppState,
  type Exercise,
  type ExerciseVersion,
  type Material,
  type MaterialRevision,
  type Segment,
} from '@listening/contracts';
import { expect, it } from 'vitest';
import { SqliteStore } from './index.js';

const now = '2026-10-30T00:00:00.000Z';

function material(): Material {
  return {
    id: 'material-one',
    learnerId: 'local',
    title: 'A catalog title',
    source: 'manual',
    sourceItemId: null,
    sourceUrl: null,
    series: null,
    chapter: null,
    narrator: null,
    language: 'en',
    difficulty: null,
    intendedUse: 'unknown',
    mediaId: 'media-one',
    durationMs: 5000,
    currentRevisionId: 'revision-one',
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
}

function revision(): MaterialRevision {
  return {
    id: 'revision-one',
    materialId: 'material-one',
    revisionNumber: 1,
    parentRevisionId: null,
    version: 1,
    rawText: 'large raw text not selected by the catalog query',
    transcriptText: 'large transcript not selected by the catalog query',
    correctedText: 'The full corrected sentence.',
    transcriptKind: 'provided',
    status: 'ready',
    createdAt: now,
    publishedAt: now,
    archivedAt: null,
  };
}

function segment(): Segment {
  return {
    id: 'segment-one',
    revisionId: 'revision-one',
    ordinal: 1,
    text: 'The sentence text is returned for catalog readiness.',
    textStartOffset: 0,
    textEndOffset: 52,
    timeStartMs: 0,
    timeEndMs: 3000,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    metadata: { key: 'speaker', value: 'Host', ruleId: 'header', ruleVersion: 1 },
    createdAt: now,
  };
}

function exercise(): Exercise {
  return {
    id: 'exercise-one',
    learnerId: 'local',
    materialId: 'material-one',
    createdAt: now,
    archivedAt: null,
  };
}

function exerciseVersion(): ExerciseVersion {
  return {
    id: 'version-one',
    exerciseId: 'exercise-one',
    versionNumber: 1,
    version: 1,
    materialRevisionId: 'revision-one',
    title: 'Version one',
    mode: 'manual',
    status: 'ready',
    segmentIds: ['segment-one'],
    blankIds: [],
    generationSettings: {},
    createdAt: now,
    publishedAt: now,
  };
}

it('reads only material catalog data and leaves unrelated poisoned payloads untouched', () => {
  const store = new SqliteStore<AppState>(':memory:', () =>
    createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now }),
  );
  try {
    store.runFullSnapshot((state) => {
      state.materials.push(material());
      state.materialRevisions.push(revision());
      state.segments.push(segment());
      state.exercises.push(exercise());
      state.exerciseVersions.push(exerciseVersion());
    });
    store.db
      .prepare(
        "INSERT INTO state_rows(entity,id,position,json) VALUES('blanks','poison-blank',0,'not-json')",
      )
      .run();
    store.db
      .prepare(
        "INSERT INTO state_rows(entity,id,position,json) VALUES('attempts','poison-history',0,'{}')",
      )
      .run();

    const catalog = store.readMaterialCatalog();

    expect(catalog.materials).toEqual([material()]);
    expect(catalog.revisions).toEqual([{ id: 'revision-one', status: 'ready' }]);
    expect(catalog.segments).toEqual([
      {
        id: 'segment-one',
        revisionId: 'revision-one',
        ordinal: 1,
        text: segment().text,
        timeStartMs: 0,
        timeEndMs: 3000,
        alignmentStatus: 'manual',
        excludedFromExercises: false,
        metadata: segment().metadata,
      },
    ]);
    expect(catalog.exercises).toEqual([
      { id: 'exercise-one', materialId: 'material-one', archivedAt: null },
    ]);
    expect(catalog.exerciseVersions).toEqual([
      {
        exerciseId: 'exercise-one',
        materialRevisionId: 'revision-one',
        status: 'ready',
      },
    ]);
  } finally {
    store.close();
  }
});

it.each([
  { entity: 'materials', id: 'material-one', field: '$.id', value: 'wrong-id', message: /主键/ },
  {
    entity: 'segments',
    id: 'segment-one',
    field: '$.alignmentStatus',
    value: 17,
    message: /alignmentStatus/,
  },
  {
    entity: 'segments',
    id: 'segment-one',
    field: '$.timeStartMs',
    value: 'wrong-time',
    message: /时间/,
  },
])('rejects a malformed relevant catalog row: $field', ({ entity, id, field, value, message }) => {
  const store = new SqliteStore<AppState>(':memory:', () =>
    createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now }),
  );
  try {
    store.runFullSnapshot((state) => {
      state.materials.push(material());
      state.materialRevisions.push(revision());
      state.segments.push(segment());
    });
    store.db
      .prepare('UPDATE state_rows SET json=json_set(json,?,?) WHERE entity=? AND id=?')
      .run(field, value, entity, id);
    expect(() => store.readMaterialCatalog()).toThrow(message);
  } finally {
    store.close();
  }
});
