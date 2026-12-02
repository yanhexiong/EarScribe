import { DatabaseSync } from 'node:sqlite';
import type {
  AppState,
  Attempt,
  Blank,
  Exercise,
  ExerciseVersion,
  Material,
  MaterialRevision,
  Segment,
  StudySession,
} from '@listening/contracts';
import { createEmptyState } from '@listening/contracts';
import type {
  LinguisticAnalyzerInput,
  LinguisticAnalyzerPort,
  LinguisticTargetInput,
  TargetLinguisticEvidence,
} from '@listening/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore, type StateRowChange } from '@listening/storage';
import { createStatisticsDefinition } from './statistics-projection.js';
import { createDerivedDefinitions } from './derived-data.js';

type ProjectionRow = NonNullable<StateRowChange['current']>;

const NOW = '2026-10-30T12:00:00.000Z';
const databases: DatabaseSync[] = [];
const stores: SqliteStore<AppState>[] = [];

afterEach(() => {
  for (const store of stores.splice(0).reverse()) store.close();
  for (const db of databases.splice(0)) db.close();
});

describe('attempt statistics projection', () => {
  it('rebuilds outcomes while preserving repeated blanks and refreshes changed blanks and segments', () => {
    const { db, projection, analyzer, inspections } = fixture();
    insertSegment(db, 'segment-a', 'He runs home');
    insertBlank(db, 'blank-a', 'segment-a', 'runs', 'verb');
    insertBlank(db, 'blank-b', 'segment-a', 'cats', 'noun');
    const firstAttempt = attemptRow('attempt-a', [
      outcome('blank-a', false, 'answered'),
      outcome('blank-a', false, 'answered'),
    ]);
    const secondAttempt = attemptRow('attempt-b', [outcome('blank-b', false, 'skipped')]);
    insertRow(db, firstAttempt);
    insertRow(db, secondAttempt);

    inTransaction(db, () => rebuildDefinition(db, projection));

    expect(outcomeRows(db)).toEqual([
      {
        attempt_id: 'attempt-a',
        outcome_position: 0,
        learner_id: 'local',
        submitted_at: '2026-10-30T12:00:00.000Z',
        blank_id: 'blank-a',
        is_correct: 0,
        state: 'answered',
        form_tag: 'verb_inflection_difference',
      },
      {
        attempt_id: 'attempt-a',
        outcome_position: 1,
        learner_id: 'local',
        submitted_at: '2026-10-30T12:00:00.000Z',
        blank_id: 'blank-a',
        is_correct: 0,
        state: 'answered',
        form_tag: 'verb_inflection_difference',
      },
      {
        attempt_id: 'attempt-b',
        outcome_position: 0,
        learner_id: 'local',
        submitted_at: '2026-10-30T12:00:00.000Z',
        blank_id: 'blank-b',
        is_correct: 0,
        state: 'skipped',
        form_tag: 'noun_plural_omission',
      },
    ]);
    expect(inspections()).toBe(2);

    const previousBlank = blankRow('blank-b', 'segment-a', 'cats', 'noun');
    const editedBlank = blankRow('blank-b', 'segment-a', 'cat', 'unknown');
    updateRow(db, editedBlank);
    inTransaction(db, () =>
      projection.apply(db, [{ previous: previousBlank, current: editedBlank }]),
    );

    let rows = outcomeRows(db);
    expect(rows).toHaveLength(3);
    expect(rows[0]?.form_tag).toBe('verb_inflection_difference');
    expect(rows[1]?.form_tag).toBe('verb_inflection_difference');
    expect(rows[2]?.form_tag).toBeNull();
    expect(inspections()).toBe(3);

    const previousSegment = segmentRow('segment-a', 'He runs home');
    const editedSegment = segmentRow('segment-a', 'He runs back home');
    updateRow(db, editedSegment);
    inTransaction(db, () =>
      projection.apply(db, [{ previous: previousSegment, current: editedSegment }]),
    );
    rows = outcomeRows(db);
    expect(rows).toHaveLength(3);
    expect(rows[2]?.form_tag).toBeNull();
    expect(inspections()).toBe(5);

    db.prepare("DELETE FROM state_rows WHERE entity='segments' AND id='segment-a'").run();
    inTransaction(db, () => projection.apply(db, [{ previous: editedSegment, current: null }]));
    rows = outcomeRows(db);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.form_tag === null)).toBe(true);
  });

  it('resumes keyset batches and keeps a new attempt inserted behind the cursor', () => {
    const { db, projection } = fixture();
    insertSegment(db, 'segment-a', 'She runs home');
    insertBlank(db, 'blank-a', 'segment-a', 'runs', 'verb');
    const first = attemptRow('attempt-b', [outcome('blank-a', false, 'answered')]);
    const second = attemptRow('attempt-c', [outcome('blank-a', true, 'answered')]);
    insertRow(db, first);
    insertRow(db, second);
    inTransaction(db, () => projection.clear(db));

    const firstProgress = inTransaction(db, () => projection.rebuildBatch(db, null, 1));
    expect(firstProgress).toEqual({
      cursor: 'attempt-b',
      processed: 1,
      total: 2,
      done: false,
    });
    expect(outcomeRows(db)).toHaveLength(1);

    const inserted = attemptRow('attempt-a', [outcome('blank-a', true, 'answered')]);
    insertRow(db, inserted);
    inTransaction(db, () => projection.apply(db, [{ previous: null, current: inserted }]));

    let cursor = firstProgress.cursor;
    while (cursor) {
      const progress = inTransaction(db, () => projection.rebuildBatch(db, cursor, 1));
      cursor = progress.done ? null : progress.cursor;
    }
    expect(outcomeRows(db)).toHaveLength(3);
    expect(
      db
        .prepare('SELECT count(*) AS count FROM statistics_attempt_outcomes WHERE attempt_id=?')
        .get('attempt-a'),
    ).toEqual({ count: 1 });
  });

  it('adds, replaces, and removes one attempt without changing other attempt rows', () => {
    const { db, projection } = fixture();
    insertSegment(db, 'segment-a', 'He runs home');
    insertBlank(db, 'blank-a', 'segment-a', 'runs', 'verb');
    insertBlank(db, 'blank-b', 'segment-a', 'cats', 'noun');
    const existing = attemptRow('attempt-existing', [outcome('blank-a', false, 'answered')]);
    insertRow(db, existing);
    inTransaction(db, () => rebuildDefinition(db, projection));
    const existingProjection = outcomeRows(db)[0];

    const added = attemptRow('attempt-added', [outcome('blank-b', true, 'answered')]);
    insertRow(db, added);
    inTransaction(db, () => projection.apply(db, [{ previous: null, current: added }]));
    let rows = outcomeRows(db);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.attempt_id === 'attempt-existing')).toEqual(existingProjection);
    expect(rows.find((row) => row.attempt_id === 'attempt-added')).toMatchObject({
      attempt_id: 'attempt-added',
      outcome_position: 0,
      blank_id: 'blank-b',
      is_correct: 1,
      state: 'answered',
      form_tag: 'noun_plural_omission',
    });

    const edited = attemptRow('attempt-added', [
      outcome('blank-a', true, 'answered'),
      outcome('blank-b', false, 'skipped'),
    ]);
    updateRow(db, edited);
    inTransaction(db, () => projection.apply(db, [{ previous: added, current: edited }]));
    rows = outcomeRows(db);
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.attempt_id === 'attempt-existing')).toEqual(existingProjection);
    expect(rows.filter((row) => row.attempt_id === 'attempt-added')).toMatchObject([
      {
        attempt_id: 'attempt-added',
        outcome_position: 0,
        blank_id: 'blank-a',
        is_correct: 1,
        state: 'answered',
      },
      {
        attempt_id: 'attempt-added',
        outcome_position: 1,
        blank_id: 'blank-b',
        is_correct: 0,
        state: 'skipped',
      },
    ]);

    db.prepare("DELETE FROM state_rows WHERE entity='attempts' AND id='attempt-added'").run();
    inTransaction(db, () => projection.apply(db, [{ previous: edited, current: null }]));
    expect(outcomeRows(db)).toEqual([existingProjection]);
  });

  it('keeps outcome counts when the blank or its segment is missing', () => {
    const { db, projection } = fixture();
    insertSegment(db, 'segment-a', 'They walk home');
    insertBlank(db, 'blank-a', 'segment-a', 'walk', 'verb');
    const attempt = attemptRow('attempt-a', [outcome('blank-a', false, 'answered')]);
    insertRow(db, attempt);
    inTransaction(db, () => rebuildDefinition(db, projection));

    const previousBlank = blankRow('blank-a', 'segment-a', 'walk', 'verb');
    db.prepare("DELETE FROM state_rows WHERE entity='blanks' AND id='blank-a'").run();
    db.prepare("DELETE FROM target_evidence WHERE blank_id='blank-a'").run();
    inTransaction(db, () => projection.apply(db, [{ previous: previousBlank, current: null }]));
    expect(outcomeRows(db)).toHaveLength(1);
    expect(outcomeRows(db)[0]?.form_tag).toBeNull();

    insertBlank(db, 'blank-a', 'segment-a', 'walk', 'verb');
    const restoredBlank = blankRow('blank-a', 'segment-a', 'walk', 'verb');
    inTransaction(db, () => projection.apply(db, [{ previous: null, current: restoredBlank }]));
    expect(outcomeRows(db)).toHaveLength(1);
    expect(outcomeRows(db)[0]?.form_tag).toBeNull();
  });

  it('rolls back source state and projected rows when statistics apply fails', () => {
    const analyzer = createAnalyzer();
    let failNextApply = false;
    let valueSeenBeforeFailure: number | undefined;
    const derivedDefinitions = createDerivedDefinitions(analyzer).map((definition) => {
      if (definition.name !== 'statistics') return definition;
      return {
        ...definition,
        apply(db: DatabaseSync, changes: readonly StateRowChange[]) {
          definition.apply(db, changes);
          if (!failNextApply) return;
          failNextApply = false;
          const observed = db
            .prepare(
              'SELECT is_correct FROM statistics_attempt_outcomes WHERE attempt_id=? AND outcome_position=0',
            )
            .get('attempt-a')?.is_correct;
          if (typeof observed !== 'number') throw new Error('injected row was not applied');
          valueSeenBeforeFailure = observed;
          throw new Error('injected statistics projection failure');
        },
      };
    });
    const store = new SqliteStore<AppState>(
      ':memory:',
      () => createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: NOW }),
      { derivedDefinitions },
    );
    stores.push(store);
    store.runFullSnapshot((state) => Object.assign(state, createStoreState()));
    drainDerived(store);

    const beforeState = store.readFullSnapshot();
    const beforeProjection = projectedRows(store.db);
    const beforeDerivedStatus = store.derivedRegistry.status(store.db);
    failNextApply = true;

    expect(() =>
      store.run(
        (state) => {
          const attempt = state.attempts.find((entry) => entry.id === 'attempt-a');
          if (!attempt) throw new Error('test attempt missing');
          attempt.answersByBlank['blank-a'] = 'runs';
          attempt.outcomes[0] = {
            ...attempt.outcomes[0]!,
            answer: 'runs',
            isCorrect: true,
          };
          attempt.correctBlankCount = 1;
          attempt.wrongBlankCount = 0;
        },
        { aggregate: 'attempt', id: 'attempt-a', learnerId: 'local' },
      ),
    ).toThrow('injected statistics projection failure');

    expect(valueSeenBeforeFailure).toBe(1);
    expect(store.readFullSnapshot()).toEqual(beforeState);
    expect(projectedRows(store.db)).toEqual(beforeProjection);
    expect(store.derivedRegistry.status(store.db)).toEqual(beforeDerivedStatus);
  });
});

function createStoreState(): AppState {
  const state = createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: NOW });
  state.materials.push({
    id: 'material-a',
    learnerId: 'local',
    title: 'Test material',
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
    durationMs: 3000,
    currentRevisionId: 'revision-a',
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
  } satisfies Material);
  state.materialRevisions.push({
    id: 'revision-a',
    materialId: 'material-a',
    revisionNumber: 1,
    parentRevisionId: null,
    version: 1,
    rawText: null,
    transcriptText: 'He runs home.',
    correctedText: 'He runs home.',
    transcriptKind: 'provided',
    status: 'ready',
    createdAt: NOW,
    publishedAt: NOW,
    archivedAt: null,
  } satisfies MaterialRevision);
  state.segments.push({
    id: 'segment-a',
    revisionId: 'revision-a',
    ordinal: 1,
    text: 'He runs home.',
    textStartOffset: 0,
    textEndOffset: 13,
    timeStartMs: 0,
    timeEndMs: 3000,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: NOW,
  } satisfies Segment);
  state.exercises.push({
    id: 'exercise-a',
    learnerId: 'local',
    materialId: 'material-a',
    createdAt: NOW,
    archivedAt: null,
  } satisfies Exercise);
  state.exerciseVersions.push({
    id: 'version-a',
    exerciseId: 'exercise-a',
    versionNumber: 1,
    version: 1,
    materialRevisionId: 'revision-a',
    title: 'Test exercise',
    mode: 'manual',
    status: 'ready',
    segmentIds: ['segment-a'],
    blankIds: ['blank-a'],
    generationSettings: {},
    createdAt: NOW,
    publishedAt: NOW,
  } satisfies ExerciseVersion);
  state.blanks.push({
    id: 'blank-a',
    exerciseVersionId: 'version-a',
    segmentId: 'segment-a',
    startOffset: 3,
    endOffset: 7,
    answer: 'runs',
    acceptedAnswers: ['runs'],
    targetLemma: null,
    partOfSpeechHint: 'verb',
    metadataSource: null,
  } satisfies Blank);
  state.sessions.push({
    id: 'session-a',
    learnerId: 'local',
    exerciseVersionId: 'version-a',
    status: 'in_progress',
    currentSegmentId: 'segment-a',
    startedAt: NOW,
    completedAt: null,
    version: 1,
  } satisfies StudySession);
  state.attempts.push({
    id: 'attempt-a',
    learnerId: 'local',
    sessionId: 'session-a',
    exerciseVersionId: 'version-a',
    segmentId: 'segment-a',
    submissionId: 'submission-a',
    answersByBlank: { 'blank-a': 'run' },
    skippedBlankIds: [],
    outcomes: [
      {
        blankId: 'blank-a',
        answer: 'run',
        state: 'answered',
        expectedAnswer: 'runs',
        isCorrect: false,
      },
    ],
    submittedBlankCount: 1,
    correctBlankCount: 0,
    wrongBlankCount: 1,
    submittedAt: NOW,
  } satisfies Attempt);
  return state;
}

function drainDerived(store: SqliteStore<AppState>): void {
  while (store.transaction(() => store.derivedRegistry.runBatch(store.db, 64))) {
    // Each committed batch leaves a resumable cursor in derived_meta.
  }
}

function projectedRows(db: DatabaseSync) {
  return {
    targetEvidence: db
      .prepare(
        'SELECT blank_id,analyzer_version,signature,evidence_json FROM target_evidence ORDER BY blank_id',
      )
      .all(),
    historyTargets: db.prepare('SELECT * FROM history_targets ORDER BY blank_id').all(),
    historySuccesses: db
      .prepare('SELECT * FROM history_successes ORDER BY source,source_id,blank_id,kind,key')
      .all(),
    statistics: outcomeRows(db),
  };
}

function fixture() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(`
    CREATE TABLE state_rows (
      entity TEXT NOT NULL,
      id TEXT NOT NULL,
      position INTEGER NOT NULL,
      segment_id TEXT,
      learner_id TEXT,
      json TEXT NOT NULL,
      PRIMARY KEY(entity,id)
    );
    CREATE TABLE target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    );
    CREATE TABLE statistics_attempt_outcomes (
      attempt_id TEXT NOT NULL,
      outcome_position INTEGER NOT NULL,
      learner_id TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      blank_id TEXT NOT NULL,
      is_correct INTEGER NOT NULL,
      state TEXT NOT NULL,
      form_tag TEXT,
      PRIMARY KEY(attempt_id,outcome_position)
    );
    CREATE INDEX statistics_attempt_outcomes_blank
      ON statistics_attempt_outcomes(blank_id,attempt_id);
  `);
  let inspectionCount = 0;
  const analyzer = createAnalyzer(() => inspectionCount++);
  return {
    db,
    analyzer,
    inspections: () => inspectionCount,
    projection: createStatisticsDefinition(analyzer),
  };
}

function rebuildDefinition(
  db: DatabaseSync,
  definition: ReturnType<typeof createStatisticsDefinition>,
): void {
  definition.clear(db);
  let cursor: string | null = null;
  for (;;) {
    const progress = definition.rebuildBatch(db, cursor, 64);
    if (progress.done) return;
    cursor = progress.cursor;
  }
}

function createAnalyzer(onInspectTarget: () => void = () => {}): LinguisticAnalyzerPort {
  return {
    inspectTarget(input) {
      onInspectTarget();
      return targetEvidence(input);
    },
    inspect(input) {
      return {
        ...targetEvidence(input),
        submittedTokens: [input.submittedAnswer],
        changes: [],
        submittedLooksLikeKnownWord: null,
        editDistance: null,
      };
    },
  };
}

function targetEvidence(
  input: LinguisticTargetInput | LinguisticAnalyzerInput,
): TargetLinguisticEvidence {
  const hint = input.partOfSpeechHint ?? 'unknown';
  const lemma = input.expectedAnswer.replace(/s$/u, '');
  return {
    expectedTokens: [input.expectedAnswer],
    partOfSpeech: hint,
    posEvidence: [],
    lemma: hint === 'noun' || hint === 'verb' ? lemma : null,
    expectedNounSingular: hint === 'noun' ? lemma : null,
    expectedVerbInfinitive: hint === 'verb' ? lemma : null,
    expectedAdjectiveBase: null,
    expectedLooksLikeKnownWord: true,
  };
}

function insertSegment(db: DatabaseSync, id: string, text: string): void {
  insertRow(db, segmentRow(id, text));
}

function segmentRow(id: string, text: string): ProjectionRow {
  return stateRow('segments', id, { id, text, ordinal: 0 });
}

function insertBlank(
  db: DatabaseSync,
  id: string,
  segmentId: string,
  answer: string,
  partOfSpeechHint: 'noun' | 'verb' | 'unknown',
): void {
  insertRow(db, blankRow(id, segmentId, answer, partOfSpeechHint));
}

function blankRow(
  id: string,
  segmentId: string,
  answer: string,
  partOfSpeechHint: 'noun' | 'verb' | 'unknown',
): ProjectionRow {
  return stateRow(
    'blanks',
    id,
    {
      id,
      segmentId,
      answer,
      startOffset: 0,
      endOffset: answer.length,
      partOfSpeechHint,
    },
    { segmentId },
  );
}

function attemptRow(
  id: string,
  outcomes: Array<{ blankId: string; isCorrect: boolean; state: 'answered' | 'empty' | 'skipped' }>,
): ProjectionRow {
  return stateRow(
    'attempts',
    id,
    {
      id,
      learnerId: 'local',
      submittedAt: '2026-10-30T12:00:00.000Z',
      outcomes,
    },
    { learnerId: 'local' },
  );
}

function outcome(blankId: string, isCorrect: boolean, state: 'answered' | 'empty' | 'skipped') {
  return { blankId, isCorrect, state };
}

function stateRow(
  entity: string,
  id: string,
  value: Record<string, unknown>,
  relations: { segmentId?: string; learnerId?: string } = {},
): ProjectionRow {
  return {
    entity,
    id,
    position: 0,
    material_id: null,
    revision_id: null,
    exercise_id: null,
    exercise_version_id: null,
    segment_id: relations.segmentId ?? null,
    session_id: null,
    attempt_id: null,
    learning_item_id: null,
    observation_id: null,
    review_attempt_id: null,
    card_id: null,
    learner_id: relations.learnerId ?? null,
    shelf_id: null,
    parent_id: null,
    ordinal: null,
    json: JSON.stringify(value),
  };
}

function insertRow(db: DatabaseSync, row: ProjectionRow): void {
  db.prepare(
    'INSERT INTO state_rows(entity,id,position,segment_id,learner_id,json) VALUES(?,?,?,?,?,?)',
  ).run(row.entity, row.id, row.position, row.segment_id, row.learner_id, row.json);
}

function updateRow(db: DatabaseSync, row: ProjectionRow): void {
  db.prepare(
    'UPDATE state_rows SET position=?,segment_id=?,learner_id=?,json=? WHERE entity=? AND id=?',
  ).run(row.position, row.segment_id, row.learner_id, row.json, row.entity, row.id);
}

function outcomeRows(db: DatabaseSync) {
  return db
    .prepare(
      `
      SELECT attempt_id,outcome_position,learner_id,submitted_at,blank_id,is_correct,state,form_tag
      FROM statistics_attempt_outcomes
      ORDER BY attempt_id,outcome_position
    `,
    )
    .all();
}

function inTransaction<Result>(db: DatabaseSync, operation: () => Result): Result {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
