import { DatabaseSync } from 'node:sqlite';
import { createHistorySchema, type StateRowChange } from '@listening/storage';
import type { LinguisticAnalyzerPort, LinguisticEvidence } from '@listening/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { buildIndexedSuccessQuery } from './groups.js';
import { createHistoryDefinition } from './index.js';

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe('SQLite history index', () => {
  it('projects only successful targets, keeps source context and applies target edits', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    db.exec(`
      CREATE TABLE state_rows (
        entity TEXT NOT NULL,id TEXT NOT NULL,position INTEGER NOT NULL,
        material_id TEXT,revision_id TEXT,exercise_id TEXT,exercise_version_id TEXT,
        segment_id TEXT,session_id TEXT,attempt_id TEXT,learning_item_id TEXT,
        observation_id TEXT,review_attempt_id TEXT,card_id TEXT,learner_id TEXT,
        shelf_id TEXT,parent_id TEXT,ordinal INTEGER,json TEXT NOT NULL,
        PRIMARY KEY(entity,id)
      )
    `);
    createHistorySchema(db);
    db.exec(`CREATE TABLE target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    )`);

    const analyzerCalls: string[] = [];
    const analyzer: LinguisticAnalyzerPort = {
      inspect(input): LinguisticEvidence {
        analyzerCalls.push(input.expectedAnswer);
        return {
          expectedTokens: [input.expectedAnswer],
          submittedTokens: [input.submittedAnswer],
          changes: [],
          partOfSpeech: input.partOfSpeechHint ?? 'unknown',
          posEvidence: [],
          lemma: input.expectedAnswer.toLowerCase(),
          expectedNounSingular: input.expectedAnswer === 'dogs' ? 'dog' : null,
          expectedVerbInfinitive: null,
          expectedAdjectiveBase: null,
          submittedLooksLikeKnownWord: true,
          expectedLooksLikeKnownWord: true,
          editDistance: null,
        };
      },
    };
    const definition = createHistoryDefinition(analyzer);

    insertRow(db, row('materials', 'material-a', { id: 'material-a' }));
    insertRow(
      db,
      row(
        'materialRevisions',
        'revision-a',
        { id: 'revision-a', materialId: 'material-a' },
        { material_id: 'material-a' },
      ),
    );
    insertRow(
      db,
      row(
        'segments',
        'segment-target',
        { id: 'segment-target', text: 'The dogs bark.' },
        {
          revision_id: 'revision-a',
        },
      ),
    );
    insertRow(
      db,
      row(
        'segments',
        'segment-attempt',
        { id: 'segment-attempt', text: 'Those dogs bark.' },
        {
          revision_id: 'revision-a',
        },
      ),
    );
    insertRow(
      db,
      row(
        'exerciseVersions',
        'version-a',
        { id: 'version-a', revision_id: 'revision-a' },
        { revision_id: 'revision-a' },
      ),
    );
    const targetBlank = blank('blank-success', 'segment-target', 'dog');
    insertRow(
      db,
      row('blanks', targetBlank.id, targetBlank, {
        segment_id: 'segment-target',
        exercise_version_id: 'version-a',
        revision_id: 'revision-a',
      }),
    );
    for (let index = 0; index < 100; index += 1) {
      const unused = blank(`blank-unused-${index}`, 'segment-target', `unused-${index}`);
      insertRow(
        db,
        row('blanks', unused.id, unused, {
          segment_id: 'segment-target',
          exercise_version_id: 'version-a',
          revision_id: 'revision-a',
        }),
      );
    }
    const firstAttempt = attempt('attempt-first', 'blank-success');
    insertRow(
      db,
      row('attempts', firstAttempt.id, firstAttempt, {
        learner_id: 'local',
        segment_id: 'segment-attempt',
        exercise_version_id: 'version-a',
      }),
    );

    inTransaction(db, () => definition.clear(db));
    const firstBatch = inTransaction(db, () => definition.rebuildBatch(db, null, 1));
    expect(firstBatch).toEqual({
      cursor: JSON.stringify(['attempts', 'attempt-first']),
      processed: 1,
      total: 1,
      done: false,
    });

    expect(analyzerCalls).toEqual(['dogs']);
    expect(db.prepare('SELECT blank_id FROM history_targets ORDER BY blank_id').all()).toEqual([
      { blank_id: 'blank-success' },
    ]);
    // SQLite can reverse the join order only once the VALUES input is large.
    for (const requestedCount of [2, 65, 300]) {
      const parameters = Array.from({ length: requestedCount }, (_, index) => [
        'lexical_item',
        `key-${index}`,
        '2026-10-30T00:00:00.000Z',
      ]).flat();
      const successPlan = db
        .prepare(`EXPLAIN QUERY PLAN ${buildIndexedSuccessQuery(requestedCount)}`)
        .all(...parameters, 'local');
      expect(
        successPlan.some(
          (row) =>
            typeof row.detail === 'string' &&
            row.detail.includes('SEARCH success USING INDEX history_successes_group') &&
            row.detail.includes('kind=?') &&
            row.detail.includes('key=?') &&
            row.detail.includes('observed_at>?'),
        ),
      ).toBe(true);
    }
    const firstEvidence = db
      .prepare(
        'SELECT segment_id,version_id,revision_id,context_key FROM history_successes WHERE source_id=? AND kind=?',
      )
      .get('attempt-first', 'lexical_item');
    expect(firstEvidence).toEqual({
      segment_id: 'segment-attempt',
      version_id: 'version-a',
      revision_id: 'revision-a',
      context_key: 'material-a:segment-attempt:4:8',
    });

    const newAttempt = attempt('attempt-second', 'blank-unused-3');
    const newAttemptRow = row('attempts', newAttempt.id, newAttempt, {
      learner_id: 'local',
      segment_id: 'segment-attempt',
      exercise_version_id: 'version-a',
    });
    insertRow(db, newAttemptRow);
    const attemptChange: StateRowChange = { previous: null, current: newAttemptRow };
    db.exec('BEGIN IMMEDIATE');
    definition.apply(db, [attemptChange]);
    db.exec('COMMIT');
    const resumedBatch = inTransaction(db, () =>
      definition.rebuildBatch(db, firstBatch.cursor, 64),
    );
    expect(resumedBatch.done).toBe(true);
    expect(
      db
        .prepare('SELECT count(*) AS count FROM history_successes WHERE kind=?')
        .get('lexical_item'),
    ).toEqual({ count: 2 });
    expect(analyzerCalls).toEqual(['dogs', 'dogs']);
    expect(db.prepare('SELECT blank_id FROM history_targets ORDER BY blank_id').all()).toEqual([
      { blank_id: 'blank-success' },
      { blank_id: 'blank-unused-3' },
    ]);

    const editedBlank = { ...targetBlank, targetLemma: 'hound' };
    const previousBlankRow = row('blanks', targetBlank.id, targetBlank, {
      segment_id: 'segment-target',
      exercise_version_id: 'version-a',
      revision_id: 'revision-a',
    });
    const currentBlankRow = row('blanks', editedBlank.id, editedBlank, {
      segment_id: 'segment-target',
      exercise_version_id: 'version-a',
      revision_id: 'revision-a',
    });
    db.prepare('UPDATE state_rows SET json=? WHERE entity=? AND id=?').run(
      JSON.stringify(editedBlank),
      'blanks',
      editedBlank.id,
    );
    const blankChange: StateRowChange = { previous: previousBlankRow, current: currentBlankRow };
    db.exec('BEGIN IMMEDIATE');
    definition.apply(db, [blankChange]);
    db.exec('COMMIT');

    expect(
      db.prepare('SELECT lexical_key FROM history_targets WHERE blank_id=?').get('blank-success'),
    ).toEqual({ lexical_key: 'hound' });
    expect(
      db
        .prepare('SELECT key FROM history_successes WHERE source_id=? AND kind=?')
        .get('attempt-first', 'lexical_item'),
    ).toEqual({ key: 'hound' });
  });

  it('precomputes all blanks when a published version changes, without adding them to history targets', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    db.exec(`CREATE TABLE state_rows (
      entity TEXT NOT NULL,id TEXT NOT NULL,position INTEGER NOT NULL,
      material_id TEXT,revision_id TEXT,exercise_id TEXT,exercise_version_id TEXT,
      segment_id TEXT,session_id TEXT,attempt_id TEXT,learning_item_id TEXT,
      observation_id TEXT,review_attempt_id TEXT,card_id TEXT,learner_id TEXT,
      shelf_id TEXT,parent_id TEXT,ordinal INTEGER,json TEXT NOT NULL,
      PRIMARY KEY(entity,id)
    )`);
    createHistorySchema(db);
    db.exec(`CREATE TABLE target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    )`);
    let inspections = 0;
    const analyzer: LinguisticAnalyzerPort = {
      inspect(input): LinguisticEvidence {
        inspections += 1;
        return {
          expectedTokens: [input.expectedAnswer],
          submittedTokens: [input.submittedAnswer],
          changes: [],
          partOfSpeech: input.partOfSpeechHint ?? 'unknown',
          posEvidence: [],
          lemma: input.expectedAnswer.toLowerCase(),
          expectedNounSingular: null,
          expectedVerbInfinitive: null,
          expectedAdjectiveBase: null,
          submittedLooksLikeKnownWord: true,
          expectedLooksLikeKnownWord: true,
          editDistance: null,
        };
      },
    };
    const definition = createHistoryDefinition(analyzer);
    const revisionRow = row(
      'materialRevisions',
      'revision-a',
      {
        id: 'revision-a',
        materialId: 'material-a',
      },
      { material_id: 'material-a' },
    );
    const segmentRow = row(
      'segments',
      'segment-a',
      {
        id: 'segment-a',
        text: 'The dogs run.',
      },
      { revision_id: 'revision-a' },
    );
    const versionBefore = row(
      'exerciseVersions',
      'version-a',
      {
        id: 'version-a',
        revisionId: 'revision-a',
        publishedAt: null,
      },
      { revision_id: 'revision-a' },
    );
    const blankRow = row('blanks', 'blank-a', blank('blank-a', 'segment-a', null), {
      revision_id: 'revision-a',
      exercise_version_id: 'version-a',
      segment_id: 'segment-a',
    });
    insertRow(db, revisionRow);
    insertRow(db, segmentRow);
    insertRow(db, versionBefore);
    insertRow(db, blankRow);
    db.exec('BEGIN IMMEDIATE');
    rebuildDefinition(db, definition);
    db.exec('COMMIT');

    const versionAfter = row(
      'exerciseVersions',
      'version-a',
      {
        id: 'version-a',
        revisionId: 'revision-a',
        publishedAt: '2026-11-01T00:00:00.000Z',
      },
      { revision_id: 'revision-a' },
    );
    db.prepare("UPDATE state_rows SET json=? WHERE entity='exerciseVersions' AND id=?").run(
      versionAfter.json,
      'version-a',
    );
    db.exec('BEGIN IMMEDIATE');
    definition.apply(db, [{ previous: versionBefore, current: versionAfter }]);
    db.exec('COMMIT');

    expect(inspections).toBe(1);
    expect(db.prepare('SELECT blank_id FROM target_evidence').all()).toEqual([
      { blank_id: 'blank-a' },
    ]);
    expect(db.prepare('SELECT blank_id FROM history_targets').all()).toEqual([]);
  });
});

function rebuildDefinition(
  db: DatabaseSync,
  definition: ReturnType<typeof createHistoryDefinition>,
): void {
  definition.clear(db);
  let cursor: string | null = null;
  for (;;) {
    const progress = definition.rebuildBatch(db, cursor, 64);
    if (progress.done) return;
    cursor = progress.cursor;
  }
}

function blank(id: string, segmentId: string, targetLemma: string | null) {
  return {
    id,
    exerciseVersionId: 'version-a',
    segmentId,
    startOffset: 4,
    endOffset: 8,
    answer: 'dogs',
    acceptedAnswers: ['dogs'],
    targetLemma,
    partOfSpeechHint: 'noun',
    metadataSource: 'user',
  };
}

function attempt(id: string, blankId: string) {
  return {
    id,
    learnerId: 'local',
    sessionId: 'session-a',
    exerciseVersionId: 'version-a',
    segmentId: 'segment-attempt',
    submissionId: `${id}-submission`,
    answersByBlank: { [blankId]: 'dogs' },
    skippedBlankIds: [],
    outcomes: [
      {
        blankId,
        answer: 'dogs',
        state: 'answered',
        expectedAnswer: 'dogs',
        isCorrect: true,
      },
    ],
    submittedBlankCount: 1,
    correctBlankCount: 1,
    wrongBlankCount: 0,
    submittedAt: '2026-10-30T00:00:00.000Z',
  };
}

function row(
  entity: string,
  id: string,
  payload: unknown,
  relations: Partial<Omit<NormalizedStateRowLike, 'entity' | 'id' | 'position' | 'json'>> = {},
): NormalizedStateRowLike {
  return {
    entity,
    id,
    position: 0,
    material_id: null,
    revision_id: null,
    exercise_id: null,
    exercise_version_id: null,
    segment_id: null,
    session_id: null,
    attempt_id: null,
    learning_item_id: null,
    observation_id: null,
    review_attempt_id: null,
    card_id: null,
    learner_id: null,
    shelf_id: null,
    parent_id: null,
    ordinal: null,
    ...relations,
    json: JSON.stringify(payload),
  };
}

interface NormalizedStateRowLike {
  entity: string;
  id: string;
  position: number;
  material_id: string | null;
  revision_id: string | null;
  exercise_id: string | null;
  exercise_version_id: string | null;
  segment_id: string | null;
  session_id: string | null;
  attempt_id: string | null;
  learning_item_id: string | null;
  observation_id: string | null;
  review_attempt_id: string | null;
  card_id: string | null;
  learner_id: string | null;
  shelf_id: string | null;
  parent_id: string | null;
  ordinal: number | null;
  json: string;
}

function insertRow(db: DatabaseSync, value: NormalizedStateRowLike): void {
  db.prepare(
    `INSERT INTO state_rows(
      entity,id,position,material_id,revision_id,exercise_id,exercise_version_id,
      segment_id,session_id,attempt_id,learning_item_id,observation_id,review_attempt_id,
      card_id,learner_id,shelf_id,parent_id,ordinal,json
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    value.entity,
    value.id,
    value.position,
    value.material_id,
    value.revision_id,
    value.exercise_id,
    value.exercise_version_id,
    value.segment_id,
    value.session_id,
    value.attempt_id,
    value.learning_item_id,
    value.observation_id,
    value.review_attempt_id,
    value.card_id,
    value.learner_id,
    value.shelf_id,
    value.parent_id,
    value.ordinal,
    value.json,
  );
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
