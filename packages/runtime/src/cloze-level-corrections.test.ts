import { createEmptyState } from '@listening/contracts';
import { SqliteStore } from '@listening/storage';
import { afterEach, expect, it } from 'vitest';
import { readClozeLevelRows } from './cloze-level-read-model.js';

let store: SqliteStore<ReturnType<typeof createEmptyState>> | undefined;

afterEach(() => {
  store?.close();
  store = undefined;
});

it('counts corrected submitted and skipped blanks as correct and preserves first-correct blanks', () => {
  store = new SqliteStore(
    ':memory:',
    () => createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: '2026-01-01T00:00:00Z' }),
    { derivedDefinitions: [] },
  );
  const db = store.db;
  const insertState = db.prepare(`
    INSERT INTO state_rows(entity,id,position,exercise_version_id,session_id,attempt_id,learner_id,json)
    VALUES(?,?,?,?,?,?,?,?)
  `);
  insertState.run(
    'exerciseVersions',
    'version',
    0,
    null,
    null,
    null,
    null,
    JSON.stringify({ title: 'Corrections' }),
  );
  const completedAt = '2026-01-01T00:00:00Z';
  insertState.run(
    'sessions',
    'session',
    1,
    'version',
    null,
    null,
    'local',
    JSON.stringify({ id: 'session', exerciseVersionId: 'version', completedAt }),
  );
  for (let index = 1; index <= 3; index += 1)
    insertState.run(
      'blanks',
      `blank-${index}`,
      index + 1,
      'version',
      null,
      null,
      null,
      JSON.stringify({
        id: `blank-${index}`,
        exerciseVersionId: 'version',
        answer: `right-${index}`,
        acceptedAnswers: [],
      }),
    );
  insertState.run(
    'attempts',
    'attempt',
    5,
    'version',
    'session',
    null,
    'local',
    JSON.stringify({ id: 'attempt', sessionId: 'session', submittedAt: completedAt }),
  );
  const outcome = db.prepare(`
    INSERT INTO statistics_attempt_outcomes(
      attempt_id,outcome_position,learner_id,submitted_at,blank_id,is_correct,state,form_tag
    ) VALUES('attempt',?,?,?,?,?,?,NULL)
  `);
  outcome.run(0, 'local', completedAt, 'blank-1', 0, 'answered');
  outcome.run(1, 'local', completedAt, 'blank-2', 0, 'skipped');
  outcome.run(2, 'local', completedAt, 'blank-3', 1, 'answered');
  insertState.run(
    'attemptCorrections',
    'correction',
    6,
    null,
    null,
    'attempt',
    'local',
    JSON.stringify({
      id: 'correction',
      attemptId: 'attempt',
      correctedAt: '2026-01-01T00:00:01Z',
      answersByBlank: { 'blank-1': 'right-1', 'blank-2': 'right-2', 'blank-3': 'wrong' },
    }),
  );

  const result = readClozeLevelRows(db, 'local');
  expect(result.history[0]).toMatchObject({ blanks: 3, miss: 0, levelBefore: 0.3 });
  expect(result.history[0]?.levelAfter).toBeCloseTo(0.336);
});
