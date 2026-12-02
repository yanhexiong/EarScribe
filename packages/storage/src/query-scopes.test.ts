import { DatabaseSync } from 'node:sqlite';
import {
  createEmptyState,
  type AppState,
  type Bookshelf,
  type DailyPlan,
  type Exercise,
  type ExerciseVersion,
  type LearningItem,
  type Material,
  type MaterialRevision,
  type ReviewCard,
  type ShelfEntry,
  type Segment,
  type StudySession,
} from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { insertStateRow } from './migration.js';
import { createCurrentSchema } from './schema.js';
import { encodeState } from './state-codec.js';
import { loadQueryState } from './query-scopes.js';

const now = '2026-10-29T12:00:00.000Z';

function fixtureState(): AppState {
  const state = createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now });
  const library = state.library;
  if (!library) throw new Error('fixture requires a library state');
  const material: Material = {
    id: 'material-a',
    learnerId: 'local',
    title: 'A',
    source: 'manual',
    sourceItemId: null,
    sourceUrl: null,
    series: null,
    chapter: null,
    narrator: null,
    language: 'en',
    difficulty: null,
    intendedUse: 'unknown',
    mediaId: null,
    durationMs: 10000,
    currentRevisionId: 'revision-a',
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
  const revision: MaterialRevision = {
    id: 'revision-a',
    materialId: material.id,
    revisionNumber: 3,
    parentRevisionId: 'revision-parent',
    version: 1,
    rawText: null,
    transcriptText: null,
    correctedText: 'Dogs run here.',
    transcriptKind: 'provided',
    status: 'ready',
    createdAt: now,
    publishedAt: now,
    archivedAt: null,
  };
  const parentRevision: MaterialRevision = {
    ...revision,
    id: 'revision-parent',
    revisionNumber: 2,
    parentRevisionId: 'revision-grandparent',
  };
  const grandparentRevision: MaterialRevision = {
    ...revision,
    id: 'revision-grandparent',
    revisionNumber: 1,
    parentRevisionId: null,
    correctedText: 'Dogs ran here.',
  };
  const exercise: Exercise = {
    id: 'exercise-a',
    learnerId: 'local',
    materialId: material.id,
    createdAt: now,
    archivedAt: null,
  };
  const segment: Segment = {
    id: 'segment-a',
    revisionId: revision.id,
    ordinal: 0,
    text: 'Dogs run here.',
    textStartOffset: 0,
    textEndOffset: 14,
    timeStartMs: 0,
    timeEndMs: 5000,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: now,
  };
  const parentSegment: Segment = {
    ...segment,
    id: 'segment-parent',
    revisionId: parentRevision.id,
    text: 'Dogs walk here.',
  };
  const grandparentSegment: Segment = {
    ...segment,
    id: 'segment-grandparent',
    revisionId: grandparentRevision.id,
    text: 'Dogs lived here.',
  };
  const versionOne: ExerciseVersion = {
    id: 'version-one',
    exerciseId: exercise.id,
    versionNumber: 1,
    version: 1,
    materialRevisionId: revision.id,
    title: 'First',
    mode: 'manual',
    status: 'ready',
    segmentIds: [segment.id],
    blankIds: ['blank-one'],
    generationSettings: {},
    createdAt: now,
    publishedAt: now,
  };
  const versionTwo: ExerciseVersion = {
    ...versionOne,
    id: 'version-two',
    versionNumber: 2,
    title: 'Second',
    blankIds: ['blank-two', 'blank-three'],
  };
  const itemOne: LearningItem = {
    id: 'item-one',
    learnerId: 'local',
    version: 1,
    contextKey: `${material.id}:${segment.id}:0:4`,
    exerciseVersionId: versionOne.id,
    segmentId: segment.id,
    blankId: 'blank-one',
    targetText: 'Dogs',
    lexicalKey: 'dog',
    favorite: true,
    paused: true,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
  const itemTwo: LearningItem = {
    ...itemOne,
    id: 'item-two',
    exerciseVersionId: versionTwo.id,
    blankId: 'blank-three',
    contextKey: `${material.id}:${segment.id}:5:8`,
    lexicalKey: 'run',
    paused: false,
  };
  const session: StudySession = {
    id: 'session-two',
    learnerId: 'local',
    exerciseVersionId: versionTwo.id,
    status: 'in_progress',
    currentSegmentId: segment.id,
    startedAt: now,
    completedAt: null,
    version: 1,
  };
  const pausedCard: ReviewCard = {
    id: 'card-paused',
    learnerId: 'local',
    learningItemId: itemOne.id,
    status: 'review',
    suspensionReason: null,
    suspendedFromStatus: null,
    version: 1,
    dueAt: '2026-10-01T00:00:00.000Z',
    schedulerData: {},
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
  const activeCard: ReviewCard = {
    ...pausedCard,
    id: 'card-active',
    learningItemId: itemTwo.id,
    dueAt: '2026-10-02T00:00:00.000Z',
  };
  const shelf: Bookshelf = {
    id: 'shelf-a',
    learnerId: 'local',
    title: 'Shelf',
    kind: 'book',
    description: '',
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  const shelfEntry: ShelfEntry = {
    id: 'entry-a',
    shelfId: shelf.id,
    parentId: null,
    position: 0,
    title: 'Unit',
    kind: 'unit',
    materialRevisionId: revision.id,
    exerciseVersionId: versionTwo.id,
    createdAt: now,
  };
  const plan: DailyPlan = {
    id: 'plan-a',
    learnerId: 'local',
    date: '2026-10-29',
    version: 1,
    targetMinutes: 20,
    tasks: [
      {
        id: 'task-a',
        kind: 'study',
        title: 'Unit',
        shelfId: shelf.id,
        entryId: shelfEntry.id,
        exerciseVersionId: versionTwo.id,
        reviewCardId: null,
        reviewCardVersion: null,
        estimatedMinutes: 5,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  state.materials.push(material);
  state.materialRevisions.push(grandparentRevision, parentRevision, revision);
  state.exercises.push(exercise);
  state.segments.push(grandparentSegment, parentSegment, segment);
  state.exerciseVersions.push(versionOne, versionTwo);
  state.blanks.push(
    {
      id: 'blank-one',
      exerciseVersionId: versionOne.id,
      segmentId: segment.id,
      startOffset: 0,
      endOffset: 4,
      answer: 'Dogs',
      acceptedAnswers: ['Dogs'],
      targetLemma: 'dog',
      partOfSpeechHint: 'noun',
      metadataSource: null,
    },
    {
      id: 'blank-two',
      exerciseVersionId: versionTwo.id,
      segmentId: segment.id,
      startOffset: 0,
      endOffset: 4,
      answer: 'Dogs',
      acceptedAnswers: ['Dogs'],
      targetLemma: 'dog',
      partOfSpeechHint: 'noun',
      metadataSource: null,
    },
    {
      id: 'blank-three',
      exerciseVersionId: versionTwo.id,
      segmentId: segment.id,
      startOffset: 5,
      endOffset: 8,
      answer: 'run',
      acceptedAnswers: ['run'],
      targetLemma: 'run',
      partOfSpeechHint: 'verb',
      metadataSource: null,
    },
  );
  state.learningItems.push(itemOne, itemTwo);
  state.sessions.push(session);
  state.reviewCards.push(pausedCard, activeCard);
  library.shelves.push(shelf);
  library.entries.push(shelfEntry);
  library.plans.push(plan);
  state.errorObservations.push(
    {
      id: 'observation-dog',
      learnerId: 'local',
      learningItemId: itemOne.id,
      source: 'dictation',
      attemptId: 'attempt-dog',
      reviewAttemptId: null,
      blankId: 'blank-one',
      canonicalAnswer: 'Dogs',
      rawAnswer: 'Dog',
      responseState: 'answered',
      context: {
        materialId: material.id,
        materialRevisionId: revision.id,
        exerciseVersionId: versionOne.id,
        segmentId: segment.id,
        segmentText: segment.text,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        blankStartOffset: 0,
        blankEndOffset: 4,
      },
      observedAt: now,
      invalidatedAt: null,
      invalidationReason: null,
      deletedAt: null,
    },
    {
      id: 'observation-dog-repeat',
      learnerId: 'local',
      learningItemId: itemOne.id,
      source: 'dictation',
      attemptId: 'attempt-dog-repeat',
      reviewAttemptId: null,
      blankId: 'blank-one',
      canonicalAnswer: 'Dogs',
      rawAnswer: 'cat',
      responseState: 'answered',
      context: {
        materialId: material.id,
        materialRevisionId: revision.id,
        exerciseVersionId: versionOne.id,
        segmentId: segment.id,
        segmentText: segment.text,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        blankStartOffset: 0,
        blankEndOffset: 4,
      },
      observedAt: now,
      invalidatedAt: null,
      invalidationReason: null,
      deletedAt: null,
    },
    {
      id: 'observation-run',
      learnerId: 'local',
      learningItemId: itemTwo.id,
      source: 'dictation',
      attemptId: null,
      reviewAttemptId: null,
      blankId: 'blank-three',
      canonicalAnswer: 'run',
      rawAnswer: 'ran',
      responseState: 'answered',
      context: {
        materialId: material.id,
        materialRevisionId: revision.id,
        exerciseVersionId: versionTwo.id,
        segmentId: segment.id,
        segmentText: segment.text,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        blankStartOffset: 5,
        blankEndOffset: 8,
      },
      observedAt: now,
      invalidatedAt: null,
      invalidationReason: null,
      deletedAt: null,
    },
  );
  state.errorAnalyses.push(
    {
      id: 'analysis-dog',
      observationId: 'observation-dog',
      version: 1,
      supersedesAnalysisId: null,
      lexicalKey: 'dog',
      formLabels: [],
      causeLabels: [],
      createdAt: now,
    },
    {
      id: 'analysis-dog-repeat',
      observationId: 'observation-dog-repeat',
      version: 1,
      supersedesAnalysisId: null,
      lexicalKey: 'dog',
      formLabels: [],
      causeLabels: [],
      createdAt: now,
    },
    {
      id: 'analysis-run',
      observationId: 'observation-run',
      version: 1,
      supersedesAnalysisId: null,
      lexicalKey: 'run',
      formLabels: [],
      causeLabels: [],
      createdAt: now,
    },
  );
  return state;
}

function openDatabase(state: AppState): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  createCurrentSchema(db);
  const encoded = encodeState(state);
  db.prepare('INSERT INTO state_meta(id,json,arrays_json) VALUES(1,?,?)').run(
    encoded.metadataJson,
    encoded.arraysJson,
  );
  for (const row of encoded.rows) insertStateRow((sql) => db.prepare(sql), row);
  return db;
}

describe('purpose-specific query scopes', () => {
  it('finds an existing learning item through its stable context across versions', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const encoded = encodeState(state);
      const loaded = loadQueryState(
        state,
        {
          aggregate: 'learningItemByTarget',
          learnerId: 'local',
          exerciseVersionId: 'version-two',
          blankId: 'blank-two',
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.learningItems.map((item) => item.id)).toEqual(['item-one']);
      expect(loaded.state.blanks.map((blank) => blank.id).sort()).toEqual([
        'blank-one',
        'blank-two',
      ]);
      expect(loaded.state.segments.map((item) => item.id)).toEqual(['segment-a']);
      expect(loaded.state.materials.map((item) => item.id)).toEqual(['material-a']);
      expect(loaded.metadataJson).toBe(encoded.metadataJson);
      expect(loaded.arraysJson).toBe(encoded.arraysJson);
    } finally {
      db.close();
    }
  });

  it('keeps session lists free of attempts, segments, blanks, and revision bodies', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        { aggregate: 'sessionList', learnerId: 'local' },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.sessions.map((session) => session.id)).toEqual(['session-two']);
      expect(loaded.state.exerciseVersions.map((version) => version.id)).toEqual(['version-two']);
      expect(loaded.state.exercises.map((exercise) => exercise.id)).toEqual(['exercise-a']);
      expect(loaded.state.materials.map((material) => material.id)).toEqual(['material-a']);
      expect(loaded.state.materialRevisions).toEqual([]);
      expect(loaded.state.attempts).toEqual([]);
      expect(loaded.state.segments).toEqual([]);
      expect(loaded.state.blanks).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('loads all revision ancestors and their segments for translation lineage', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(state, { aggregate: 'revisions', ids: ['revision-a'] }, (sql) =>
        db.prepare(sql),
      );

      expect(loaded.state.materialRevisions.map((revision) => revision.id).sort()).toEqual([
        'revision-a',
        'revision-grandparent',
        'revision-parent',
      ]);
      expect(loaded.state.segments.map((segment) => segment.id).sort()).toEqual([
        'segment-a',
        'segment-grandparent',
        'segment-parent',
      ]);
    } finally {
      db.close();
    }
  });

  it('filters due review candidates before applying the requested limit', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        {
          aggregate: 'dueReviews',
          learnerId: 'local',
          now,
          limit: 1,
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.reviewCards.map((card) => card.id)).toEqual(['card-active']);
      expect(loaded.state.learningItems.map((item) => item.id)).toEqual(['item-two']);
    } finally {
      db.close();
    }
  });

  it('filters learner history to the requested lexical group in SQL', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        {
          aggregate: 'history',
          learnerId: 'local',
          view: 'groups',
          kind: 'lexical_item',
          key: 'dog',
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.errorObservations.map((observation) => observation.id).sort()).toEqual([
        'observation-dog',
        'observation-dog-repeat',
      ]);
      expect(loaded.state.errorAnalyses.map((analysis) => analysis.id).sort()).toEqual([
        'analysis-dog',
        'analysis-dog-repeat',
      ]);
    } finally {
      db.close();
    }
  });

  it('uses the key across group kinds when the kind is omitted', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        {
          aggregate: 'history',
          learnerId: 'local',
          view: 'groups',
          key: 'DOG',
          lexicalKey: 'dog',
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.errorObservations.map((observation) => observation.id).sort()).toEqual([
        'observation-dog',
        'observation-dog-repeat',
      ]);
    } finally {
      db.close();
    }
  });

  it('keeps filtered error rows and their full lexical context in the same selector', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        {
          aggregate: 'history',
          learnerId: 'local',
          view: 'errors',
          attemptId: 'attempt-dog',
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.errorObservations.map((observation) => observation.id).sort()).toEqual([
        'observation-dog',
        'observation-dog-repeat',
      ]);
    } finally {
      db.close();
    }
  });

  it('applies error cursors and limits in SQL while retaining the cursor and lexical context', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        {
          aggregate: 'history',
          learnerId: 'local',
          view: 'errors',
          limit: 1,
          cursor: 'observation-dog',
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.errorObservations.map((observation) => observation.id).sort()).toEqual([
        'observation-dog',
        'observation-dog-repeat',
      ]);

      const invalidCursor = loadQueryState(
        state,
        {
          aggregate: 'history',
          learnerId: 'local',
          view: 'errors',
          limit: 1,
          cursor: 'missing-observation',
        },
        (sql) => db.prepare(sql),
      );
      expect(
        invalidCursor.state.errorObservations.map((observation) => observation.id).sort(),
      ).toEqual(['observation-dog', 'observation-dog-repeat']);
    } finally {
      db.close();
    }
  });

  it('loads only the error page and its item/analysis rows when history is read separately', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        {
          aggregate: 'history',
          learnerId: 'local',
          view: 'errors',
          attemptId: 'attempt-dog',
          includeHistory: false,
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.errorObservations.map((observation) => observation.id)).toEqual([
        'observation-dog',
      ]);
      expect(loaded.state.errorAnalyses.map((analysis) => analysis.observationId)).toEqual([
        'observation-dog',
      ]);
      expect(loaded.state.learningItems.map((item) => item.id)).toEqual(['item-one']);
      expect(loaded.state.attempts).toEqual([]);
      expect(loaded.state.reviewAttempts).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('loads every current shelf when the daily setting has an empty shelf selection', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        { aggregate: 'library', learnerId: 'local', view: 'generateToday', now },
        (sql) => db.prepare(sql),
      );

      expect(loaded.state.library?.shelves.map((shelf) => shelf.id)).toEqual(['shelf-a']);
      expect(loaded.state.library?.entries.map((entry) => entry.id)).toEqual(['entry-a']);
      expect(loaded.state.library?.plans.map((plan) => plan.id)).toEqual(['plan-a']);
    } finally {
      db.close();
    }
  });

  it('selects material-referencing plan rows for deletion impact', () => {
    const state = fixtureState();
    const db = openDatabase(state);
    try {
      const loaded = loadQueryState(
        state,
        { aggregate: 'materialDeletion', learnerId: 'local', materialId: 'material-a' },
        (sql) => db.prepare(sql),
      );

      expect(loaded.rootFound).toBe(true);
      expect(loaded.state.library?.plans.map((plan) => plan.id)).toEqual(['plan-a']);
      expect(loaded.state.exerciseVersions.map((version) => version.id)).toEqual([
        'version-one',
        'version-two',
      ]);
    } finally {
      db.close();
    }
  });
});
