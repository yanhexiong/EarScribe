import { createEmptyState } from '@listening/contracts';
import { SqliteStore } from '@listening/storage';
import { afterEach, expect, it } from 'vitest';
import { readClozeLevelRows } from './cloze-level-read-model.js';

let store: SqliteStore<ReturnType<typeof createEmptyState>> | undefined;

afterEach(() => {
  store?.close();
  store = undefined;
});

it('uses first outcomes, latest per-blank corrections, completed sessions and no review attempts', () => {
  store = new SqliteStore(
    ':memory:',
    () => createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: '2026-01-01T00:00:00Z' }),
    { derivedDefinitions: [] },
  );
  addSession(store, 'session-done', '2026-01-01T00:00:00Z', true);
  addSession(store, 'session-open', null, true);
  addVersion(store, 'version-done', 'Progress unit');
  addVersion(store, 'version-open', 'Incomplete unit');
  for (let index = 1; index <= 4; index += 1)
    addBlank(store, `blank-${index}`, 'version-done', index === 2 ? 'right' : `answer-${index}`);
  addBlank(store, 'open-blank', 'version-open', 'answer');

  addAttempt(store, 'attempt-first', 'session-done', '2026-01-01T00:00:01Z');
  addAttemptOutcome(store, 'attempt-first', 'blank-1', '2026-01-01T00:00:01Z', false);
  addAttemptOutcome(store, 'attempt-first', 'blank-2', '2026-01-01T00:00:01Z', true);
  addAttemptOutcome(store, 'attempt-first', 'blank-3', '2026-01-01T00:00:01Z', false);
  addAttemptOutcome(store, 'attempt-first', 'blank-4', '2026-01-01T00:00:01Z', false);
  addAttempt(store, 'attempt-retry', 'session-done', '2026-01-01T00:00:02Z');
  addAttemptOutcome(store, 'attempt-retry', 'blank-1', '2026-01-01T00:00:02Z', true);
  addAttempt(store, 'attempt-open', 'session-open', '2026-01-01T00:00:03Z');
  addAttemptOutcome(store, 'attempt-open', 'open-blank', '2026-01-01T00:00:03Z', true);
  addReviewAttempt(store, 'review-correct', 'blank-1');

  addCorrection(store, 'correction-one', 'attempt-first', '2026-01-01T00:00:04Z', {
    'blank-1': 'right',
    'blank-2': 'wrong',
  });
  addCorrection(store, 'correction-two', 'attempt-first', '2026-01-01T00:00:05Z', {
    'blank-1': 'wrong',
  });

  const result = readClozeLevelRows(store.db, 'local');
  expect(result.basis).toEqual({ sessions: 1, blanks: 4, updatedAt: '2026-01-01T00:00:00Z' });
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({
    completedAt: '2026-01-01T00:00:00Z',
    sessionId: 'session-done',
    exerciseTitle: 'Progress unit',
    blanks: 4,
    miss: 0.75,
    levelBefore: 0.3,
  });
  expect(result.history[0]?.levelAfter).toBeCloseTo(0.22);
});

function addSession(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  id: string,
  completedAt: string | null,
  versionExists: boolean,
): void {
  insertStateRow(
    target,
    'sessions',
    id,
    {
      learnerId: 'local',
      exerciseVersionId: versionExists
        ? id === 'session-open'
          ? 'version-open'
          : 'version-done'
        : '',
      status: completedAt ? 'completed' : 'in_progress',
      completedAt,
    },
    { learner_id: 'local' },
  );
}

function addVersion(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  id: string,
  title: string,
): void {
  insertStateRow(target, 'exerciseVersions', id, { id, title });
}

function addBlank(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  id: string,
  versionId: string,
  answer: string,
): void {
  insertStateRow(target, 'blanks', id, {
    id,
    exerciseVersionId: versionId,
    answer,
    acceptedAnswers: [],
  });
}

function addAttempt(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  id: string,
  sessionId: string,
  submittedAt: string,
): void {
  insertStateRow(
    target,
    'attempts',
    id,
    { id, sessionId, learnerId: 'local', submittedAt, outcomes: [] },
    { session_id: sessionId, learner_id: 'local' },
  );
}

function addAttemptOutcome(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  attemptId: string,
  blankId: string,
  submittedAt: string,
  correct: boolean,
): void {
  target.db
    .prepare(
      `INSERT INTO statistics_attempt_outcomes(
        attempt_id,outcome_position,learner_id,submitted_at,blank_id,is_correct,state,form_tag
      ) VALUES(?,?,?,?,?,?,?,NULL)`,
    )
    .run(
      attemptId,
      nextOutcomePosition(target, attemptId),
      'local',
      submittedAt,
      blankId,
      Number(correct),
      'answered',
    );
}

function addCorrection(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  id: string,
  attemptId: string,
  correctedAt: string,
  answersByBlank: Record<string, string>,
): void {
  insertStateRow(
    target,
    'attemptCorrections',
    id,
    { id, attemptId, correctedAt, answersByBlank },
    { attempt_id: attemptId },
  );
}

function addReviewAttempt(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  id: string,
  blankId: string,
): void {
  insertStateRow(target, 'reviewAttempts', id, {
    id,
    blankId,
    learnerId: 'local',
    isCorrect: true,
  });
}

function nextOutcomePosition(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  attemptId: string,
): number {
  const row = target.db
    .prepare('SELECT count(*) AS total FROM statistics_attempt_outcomes WHERE attempt_id=?')
    .get(attemptId);
  if (!row || typeof row.total !== 'number') throw new Error('作答投影数量无效');
  return row.total;
}

function insertStateRow(
  target: SqliteStore<ReturnType<typeof createEmptyState>>,
  entity: string,
  id: string,
  payload: Record<string, unknown>,
  relations: { session_id?: string; attempt_id?: string; learner_id?: string } = {},
): void {
  const relationId =
    typeof payload.exerciseVersionId === 'string' ? payload.exerciseVersionId : null;
  target.db
    .prepare(
      `
      INSERT INTO state_rows(entity,id,position,exercise_version_id,session_id,attempt_id,learner_id,json)
      VALUES(?,?,?,?,?,?,?,?)
    `,
    )
    .run(
      entity,
      id,
      stateRowCount(target),
      relationId,
      relations.session_id ?? null,
      relations.attempt_id ?? null,
      relations.learner_id ?? null,
      JSON.stringify(payload),
    );
}

function stateRowCount(target: SqliteStore<ReturnType<typeof createEmptyState>>): number {
  const row = target.db.prepare('SELECT count(*) AS total FROM state_rows').get();
  if (!row || typeof row.total !== 'number') throw new Error('数据库行数无效');
  return row.total;
}
