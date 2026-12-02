import type { DatabaseSync } from 'node:sqlite';
import { batches } from './batches.js';

export interface ClozeAnswerHistoryRecord {
  target: string;
  correctCount: number;
  incorrectCount: number;
  lastAttemptAt: string;
}

const maximumTermsPerQuery = 8000;

/** Aggregates canonical answer records for exact candidate forms without decoding attempt rows. */
export function readClozeAnswerHistory(
  db: DatabaseSync,
  learnerId: string,
  candidateTerms: readonly string[],
): ClozeAnswerHistoryRecord[] {
  const terms = [...new Set(candidateTerms.map(normalizeTerm).filter(Boolean))];
  const history: ClozeAnswerHistoryRecord[] = [];
  for (const batch of batches(terms, maximumTermsPerQuery)) {
    const rows = db
      .prepare(
        `WITH target_terms(target) AS (VALUES ${batch.map(() => '(?)').join(',')}), answers AS (
          SELECT ${normalized("json_extract(outcome.value,'$.expectedAnswer')")} AS target,
            json_extract(attempt.json,'$.submittedAt') AS attempted_at,
            json_extract(outcome.value,'$.isCorrect') AS is_correct
          FROM state_rows attempt
          JOIN json_each(attempt.json,'$.outcomes') outcome
          WHERE attempt.entity='attempts' AND attempt.learner_id=?
          UNION ALL
          SELECT ${normalized("json_extract(item.json,'$.targetText')")} AS target,
            json_extract(review.json,'$.observedAt') AS attempted_at,
            json_extract(review.json,'$.isCorrect') AS is_correct
          FROM state_rows review
          JOIN state_rows card ON card.entity='reviewCards' AND card.id=review.card_id
          JOIN state_rows item ON item.entity='learningItems' AND item.id=card.learning_item_id
          WHERE review.entity='reviewAttempts' AND review.learner_id=? AND item.learner_id=?
        )
        SELECT answers.target,
          SUM(CASE WHEN answers.is_correct=1 THEN 1 ELSE 0 END) AS correct_count,
          SUM(CASE WHEN answers.is_correct=0 THEN 1 ELSE 0 END) AS incorrect_count,
          MAX(answers.attempted_at) AS last_attempt_at
        FROM answers
        WHERE answers.target IN (SELECT target FROM target_terms)
        GROUP BY answers.target
        ORDER BY answers.target`,
      )
      .all(...batch, learnerId, learnerId, learnerId);
    for (const row of rows) history.push(decodeHistoryRow(row));
  }
  return history;
}

function normalized(value: string): string {
  return `lower(replace(trim(${value}),'’',char(39)))`;
}

function normalizeTerm(value: string): string {
  return value.trim().toLocaleLowerCase('en-US').replace(/[’]/gu, "'");
}

function decodeHistoryRow(value: unknown): ClozeAnswerHistoryRecord {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('target' in value) ||
    typeof value.target !== 'string' ||
    !('correct_count' in value) ||
    typeof value.correct_count !== 'number' ||
    !('incorrect_count' in value) ||
    typeof value.incorrect_count !== 'number' ||
    !('last_attempt_at' in value) ||
    typeof value.last_attempt_at !== 'string'
  )
    throw new Error('挖空作答历史查询结果格式无效');
  return {
    target: value.target,
    correctCount: value.correct_count,
    incorrectCount: value.incorrect_count,
    lastAttemptAt: value.last_attempt_at,
  };
}
