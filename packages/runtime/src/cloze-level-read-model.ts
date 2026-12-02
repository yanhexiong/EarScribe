import { gradeAnswer, foldClozeLearningLevel } from '@listening/domain';
import type { CompletedClozeSession } from '@listening/domain';
import type { ClozeLevelView } from '@listening/contracts';
import type { DatabaseSync } from 'node:sqlite';

interface SessionOutcomeRow {
  session_id: unknown;
  completed_at: unknown;
  exercise_title: unknown;
  blank_count: unknown;
  blank_id: unknown;
  attempt_id: unknown;
  first_is_correct: unknown;
  corrected_answer: unknown;
  answer_text: unknown;
  accepted_answers_json: unknown;
}

interface SessionProgress {
  session: CompletedClozeSession;
  firstCorrectByBlank: Map<string, boolean>;
  latestCorrectionByBlank: Map<string, boolean>;
}

const clozeLevelSql = `
  WITH completed_sessions AS (
    SELECT
      session.id AS session_id,
      json_extract(session.json,'$.completedAt') AS completed_at,
      COALESCE(NULLIF(json_extract(version.json,'$.title'),''),'未命名练习') AS exercise_title,
      session.exercise_version_id AS version_id,
      (SELECT count(*) FROM state_rows blank
        WHERE blank.entity='blanks' AND blank.exercise_version_id=session.exercise_version_id
      ) AS blank_count
    FROM state_rows session
    LEFT JOIN state_rows version
      ON version.entity='exerciseVersions' AND version.id=session.exercise_version_id
    WHERE session.entity='sessions'
      AND session.learner_id=?
      AND json_extract(session.json,'$.completedAt') IS NOT NULL
  ), ranked_outcomes AS (
    SELECT
      attempt.session_id,
      outcome.attempt_id,
      outcome.blank_id,
      outcome.is_correct,
      ROW_NUMBER() OVER (
        PARTITION BY attempt.session_id,outcome.blank_id
        ORDER BY outcome.submitted_at,attempt.id,outcome.outcome_position
      ) AS submit_rank
    FROM statistics_attempt_outcomes outcome
    JOIN state_rows attempt
      ON attempt.entity='attempts' AND attempt.id=outcome.attempt_id
    JOIN completed_sessions session ON session.session_id=attempt.session_id
    WHERE outcome.learner_id=?
  ), first_outcomes AS (
    SELECT session_id,attempt_id,blank_id,is_correct
    FROM ranked_outcomes
    WHERE submit_rank=1
  )
  SELECT
    session.session_id,
    session.completed_at,
    session.exercise_title,
    session.blank_count,
    first.blank_id,
    first.attempt_id,
    first.is_correct AS first_is_correct,
    correction_answer.value AS corrected_answer,
    json_extract(blank.json,'$.answer') AS answer_text,
    json_extract(blank.json,'$.acceptedAnswers') AS accepted_answers_json
  FROM completed_sessions session
  LEFT JOIN first_outcomes first ON first.session_id=session.session_id
  LEFT JOIN state_rows blank ON blank.entity='blanks' AND blank.id=first.blank_id
  LEFT JOIN state_rows correction
    ON correction.entity='attemptCorrections' AND correction.attempt_id=first.attempt_id
  LEFT JOIN json_each(correction.json,'$.answersByBlank') correction_answer
    ON correction_answer.key=first.blank_id
  ORDER BY session.completed_at,session.session_id,first.blank_id,
    correction.json IS NOT NULL,
    json_extract(correction.json,'$.correctedAt'),correction.id
`;

/** Replays the indexed statistics source; no mutable level value is stored. */
export function readClozeLevelRows(db: DatabaseSync, learnerId: string): ClozeLevelView {
  const rows = db.prepare(clozeLevelSql).all(learnerId, learnerId).map(decodeSessionOutcomeRow);
  const sessions = foldRows(rows);
  const folded = foldClozeLearningLevel(sessions);
  return { ...folded, step: Math.round(folded.level * 9) + 1 };
}

function foldRows(rows: readonly SessionOutcomeRow[]): CompletedClozeSession[] {
  const sessions = new Map<string, SessionProgress>();
  for (const row of rows) {
    const progress = sessionProgress(sessions, row);
    if (typeof row.blank_id !== 'string' || typeof row.attempt_id !== 'string') continue;
    if (!progress.firstCorrectByBlank.has(row.blank_id))
      progress.firstCorrectByBlank.set(row.blank_id, row.first_is_correct === 1);
    const corrected = correctedAnswerIsCorrect(row);
    if (corrected !== null) progress.latestCorrectionByBlank.set(row.blank_id, corrected);
  }
  return [...sessions.values()].map(
    ({ session, firstCorrectByBlank, latestCorrectionByBlank }) => ({
      ...session,
      missedBlanks:
        session.blanks -
        [...firstCorrectByBlank].filter(
          ([blankId, firstCorrect]) =>
            firstCorrect || latestCorrectionByBlank.get(blankId) === true,
        ).length,
    }),
  );
}

function sessionProgress(
  sessions: Map<string, SessionProgress>,
  row: SessionOutcomeRow,
): SessionProgress {
  if (typeof row.session_id !== 'string' || typeof row.completed_at !== 'string')
    throw new Error('完成会话的难度统计行无效');
  const existing = sessions.get(row.session_id);
  if (existing) return existing;
  if (
    typeof row.exercise_title !== 'string' ||
    typeof row.blank_count !== 'number' ||
    !Number.isInteger(row.blank_count) ||
    row.blank_count < 0
  )
    throw new Error('完成会话的挖空数量无效');
  const progress: SessionProgress = {
    session: {
      sessionId: row.session_id,
      completedAt: row.completed_at,
      exerciseTitle: row.exercise_title,
      blanks: row.blank_count,
      missedBlanks: row.blank_count,
    },
    firstCorrectByBlank: new Map(),
    latestCorrectionByBlank: new Map(),
  };
  sessions.set(row.session_id, progress);
  return progress;
}

function correctedAnswerIsCorrect(row: SessionOutcomeRow): boolean | null {
  if (typeof row.corrected_answer !== 'string') return null;
  if (typeof row.answer_text !== 'string') return false;
  const accepted = readAcceptedAnswers(row.accepted_answers_json);
  return gradeAnswer(row.corrected_answer, row.answer_text, accepted).isCorrect;
}

function readAcceptedAnswers(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string'))
    throw new Error('挖空接受答案列表无效');
  return parsed;
}

function decodeSessionOutcomeRow(value: unknown): SessionOutcomeRow {
  if (!isRecord(value)) throw new Error('完成会话的难度统计行无效');
  const row = value;
  if (
    typeof row.session_id !== 'string' ||
    typeof row.completed_at !== 'string' ||
    typeof row.exercise_title !== 'string' ||
    typeof row.blank_count !== 'number' ||
    (row.blank_id !== null && typeof row.blank_id !== 'string') ||
    (row.attempt_id !== null && typeof row.attempt_id !== 'string') ||
    (row.first_is_correct !== null && row.first_is_correct !== 0 && row.first_is_correct !== 1) ||
    (row.corrected_answer !== null && typeof row.corrected_answer !== 'string') ||
    (row.answer_text !== null && typeof row.answer_text !== 'string') ||
    (row.accepted_answers_json !== null && typeof row.accepted_answers_json !== 'string')
  )
    throw new Error('完成会话的难度统计行无效');
  return {
    session_id: row.session_id,
    completed_at: row.completed_at,
    exercise_title: row.exercise_title,
    blank_count: row.blank_count,
    blank_id: row.blank_id,
    attempt_id: row.attempt_id,
    first_is_correct: row.first_is_correct,
    corrected_answer: row.corrected_answer,
    answer_text: row.answer_text,
    accepted_answers_json: row.accepted_answers_json,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
