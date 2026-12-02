import { batches } from './batches.js';
import type { StateQuery } from '@listening/contracts';
import type { SqlQuery } from './state-codec.js';
import type { StateSelectionBuilder } from './state-selection.js';
import {
  rowObject,
  selectExerciseVersionMetadata,
  selectLearningItems,
  selectReviewCards,
  selectedRows,
} from './query-scope-state.js';

type HistoryQuery = Extract<StateQuery, { aggregate: 'history' }>;
type DueReviewsQuery = Extract<StateQuery, { aggregate: 'dueReviews' }>;

/** Loads error-group inputs and only successful attempt outcomes that can prove later recall. */
export function loadLearnerHistoryGraph(builder: StateSelectionBuilder, learnerId: string): void {
  builder.select(
    'errorObservations',
    "SELECT * FROM state_rows WHERE entity='errorObservations' AND learner_id=? ORDER BY position",
    learnerId,
  );
  completeLearnerHistoryGraph(builder, learnerId);
}

function completeLearnerHistoryGraph(builder: StateSelectionBuilder, learnerId: string): void {
  const observations = selectedRows(builder, 'errorObservations');
  if (observations.length === 0) return;

  const observationIds = observations.map((row) => row.id);
  builder.selectRelations('errorAnalyses', 'observation_id', observationIds);
  const itemIds = [...new Set(observations.map((row) => row.learning_item_id).filter(isString))];
  selectLearningItems(builder, itemIds);

  const attemptIds = [...new Set(observations.map((row) => row.attempt_id).filter(isString))];
  if (attemptIds.length) builder.selectRelations('attemptCorrections', 'attempt_id', attemptIds);

  const cards = selectedRows(builder, 'reviewCards');
  if (cards.length)
    selectReviewCards(
      builder,
      cards.map((row) => row.id),
      false,
      false,
    );

  const earliestObservationAt = observations.reduce<string | null>((earliest, row) => {
    const value = rowObject(row, '错误观察').observedAt;
    if (typeof value !== 'string') throw new Error(`错误观察时间无效：${row.id}`);
    return earliest === null || value < earliest ? value : earliest;
  }, null);
  if (earliestObservationAt !== null) {
    selectRecallCandidateAttempts(builder, learnerId, earliestObservationAt);
    selectRecallCandidateReviewAttempts(builder, learnerId, earliestObservationAt);
  }
}

export function loadHistoryQuery(
  builder: StateSelectionBuilder,
  query: HistoryQuery,
  _sql: SqlQuery,
): void {
  if (query.view === 'errors') {
    selectErrorQueryObservations(builder, query);
    const pageRows = selectedRows(builder, 'errorObservations');
    if (pageRows.length) {
      const observationIds = pageRows.map((row) => row.id);
      builder.selectRelations('errorAnalyses', 'observation_id', observationIds);
      const itemIds = [...new Set(pageRows.map((row) => row.learning_item_id).filter(isString))];
      builder.selectIds('learningItems', itemIds);
      if (query.includeHistory !== false) {
        const keys = new Set<string>();
        for (const id of itemIds) {
          const item = builder.entityRow('learningItems', id);
          if (!item) continue;
          const lexicalKey = rowObject(item, '学习项').lexicalKey;
          if (typeof lexicalKey === 'string' && lexicalKey) keys.add(lexicalKey);
        }
        if (keys.size) selectLexicalHistory(builder, query.learnerId, [...keys]);
        completeLearnerHistoryGraph(builder, query.learnerId);
      }
    }
    if (query.cursor) builder.selectIds('errorObservations', [query.cursor]);
    return;
  } else if (query.key) {
    selectGroupObservations(builder, query, query.kind, query.key);
  } else {
    builder.select(
      'errorObservations',
      `SELECT * FROM state_rows WHERE entity='errorObservations' AND learner_id=?
        ${query.includeInvalidated ? '' : "AND json_extract(json,'$.invalidatedAt') IS NULL"}
        ${query.includeDeleted ? '' : "AND json_extract(json,'$.deletedAt') IS NULL"}
        ORDER BY position`,
      query.learnerId,
    );
  }
  completeLearnerHistoryGraph(builder, query.learnerId);
}

function selectErrorQueryObservations(builder: StateSelectionBuilder, query: HistoryQuery): void {
  const conditions = ["o.entity='errorObservations'", 'o.learner_id=?'];
  const parameters: Array<string | number> = [query.learnerId];
  if (!query.includeInvalidated) conditions.push("json_extract(o.json,'$.invalidatedAt') IS NULL");
  if (!query.includeDeleted) conditions.push("json_extract(o.json,'$.deletedAt') IS NULL");
  if (query.attemptId) {
    conditions.push('o.attempt_id=?');
    parameters.push(query.attemptId);
  }
  if (query.source) {
    conditions.push("json_extract(o.json,'$.source')=?");
    parameters.push(query.source);
  }
  if (query.from !== undefined) {
    conditions.push("json_extract(o.json,'$.observedAt')>=?");
    parameters.push(query.from);
  }
  if (query.to !== undefined) {
    conditions.push("json_extract(o.json,'$.observedAt')<=?");
    parameters.push(query.to);
  }
  if (query.lexicalKey) {
    conditions.push(`(
      EXISTS (
        SELECT 1 FROM state_rows a
        WHERE a.entity='errorAnalyses' AND a.observation_id=o.id
          AND json_extract(a.json,'$.lexicalKey')=?
          AND NOT EXISTS (
            SELECT 1 FROM state_rows newer
            WHERE newer.entity='errorAnalyses' AND newer.observation_id=a.observation_id
              AND json_extract(newer.json,'$.version')>json_extract(a.json,'$.version')
          )
      ) OR NOT EXISTS (
        SELECT 1 FROM state_rows a
        WHERE a.entity='errorAnalyses' AND a.observation_id=o.id
          AND json_extract(a.json,'$.lexicalKey') IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM state_rows newer
            WHERE newer.entity='errorAnalyses' AND newer.observation_id=a.observation_id
              AND json_extract(newer.json,'$.version')>json_extract(a.json,'$.version')
          )
      )
    )`);
    parameters.push(query.lexicalKey);
  }
  if (query.formTag) {
    conditions.push(
      latestAnalysisHasLabelSql('formLabels', "json_extract(label.value,'$.status')<>'rejected'"),
    );
    parameters.push(query.formTag);
  }
  if (query.causeTag) {
    conditions.push(
      latestAnalysisHasLabelSql('causeLabels', "json_extract(label.value,'$.status')='confirmed'"),
    );
    parameters.push(query.causeTag);
  }
  const cursorCte = query.cursor
    ? `WITH cursor AS MATERIALIZED (
        SELECT c.position,c.json FROM state_rows c
        WHERE c.entity='errorObservations' AND c.id=?
          AND ${conditions.map((condition) => condition.replace(/\bo\./gu, 'c.')).join(' AND ')}
      ) `
    : '';
  const cursorCondition = query.cursor
    ? `AND (
        NOT EXISTS (SELECT 1 FROM cursor)
        OR EXISTS (
          SELECT 1 FROM cursor c
          WHERE json_extract(o.json,'$.observedAt') < json_extract(c.json,'$.observedAt')
            OR (
              json_extract(o.json,'$.observedAt') = json_extract(c.json,'$.observedAt')
              AND o.position > c.position
            )
        )
      )`
    : '';
  const limit =
    query.limit === undefined ? 100 : Math.max(1, Math.min(500, Math.floor(query.limit)));
  builder.select(
    'errorObservations',
    `${cursorCte}SELECT o.* FROM state_rows o WHERE ${conditions.join(' AND ')} ${cursorCondition}
      ORDER BY json_extract(o.json,'$.observedAt') DESC,o.position ASC LIMIT ?`,
    ...(query.cursor ? [query.cursor, ...parameters] : []),
    ...parameters,
    limit,
  );
}

function selectGroupObservations(
  builder: StateSelectionBuilder,
  query: HistoryQuery,
  kind: HistoryQuery['kind'],
  key: string,
): void {
  const conditions = ["o.entity='errorObservations'", 'o.learner_id=?'];
  const parameters: Array<string | number> = [query.learnerId];
  if (!query.includeInvalidated) conditions.push("json_extract(o.json,'$.invalidatedAt') IS NULL");
  if (!query.includeDeleted) conditions.push("json_extract(o.json,'$.deletedAt') IS NULL");
  const lexical = `EXISTS (
      SELECT 1 FROM state_rows item
      WHERE item.entity='learningItems' AND item.id=o.learning_item_id AND item.learner_id=?
        AND (json_extract(item.json,'$.lexicalKey')=? OR EXISTS (
          SELECT 1 FROM state_rows a
          WHERE a.entity='errorAnalyses' AND a.observation_id=o.id
            AND json_extract(a.json,'$.lexicalKey')=?
            AND NOT EXISTS (
              SELECT 1 FROM state_rows newer
              WHERE newer.entity='errorAnalyses' AND newer.observation_id=a.observation_id
                AND json_extract(newer.json,'$.version')>json_extract(a.json,'$.version')
            )
        ))
    )`;
  const form = latestAnalysisHasLabelSql(
    'formLabels',
    "json_extract(label.value,'$.status')<>'rejected'",
  );
  const cause = latestAnalysisHasLabelSql(
    'causeLabels',
    "json_extract(label.value,'$.status')='confirmed'",
  );
  const lexicalKey = query.lexicalKey ?? key;
  if (kind === 'lexical_item') {
    conditions.push(lexical);
    parameters.push(query.learnerId, lexicalKey, lexicalKey);
  } else if (kind === 'error_form') {
    conditions.push(form);
    parameters.push(key);
  } else if (kind === 'learning_cause') {
    conditions.push(cause);
    parameters.push(key);
  } else {
    conditions.push(`(${lexical} OR ${form} OR ${cause})`);
    parameters.push(query.learnerId, lexicalKey, lexicalKey, key, key);
  }
  const statement = `SELECT o.* FROM state_rows o WHERE ${conditions.join(' AND ')} ORDER BY o.position`;
  builder.select('errorObservations', statement, ...parameters);
}

function selectLexicalHistory(
  builder: StateSelectionBuilder,
  learnerId: string,
  keys: readonly string[],
): void {
  for (const batch of batches(keys, 300)) {
    const placeholders = batch.map(() => '?').join(',');
    builder.select(
      'errorObservations',
      `SELECT o.* FROM state_rows o
        JOIN state_rows item ON item.entity='learningItems'
          AND item.id=o.learning_item_id AND item.learner_id=?
        WHERE o.entity='errorObservations' AND o.learner_id=?
          AND json_extract(o.json,'$.invalidatedAt') IS NULL
          AND json_extract(o.json,'$.deletedAt') IS NULL
          AND (
            json_extract(item.json,'$.lexicalKey') IN (${placeholders})
            OR EXISTS (
              SELECT 1 FROM state_rows a
              WHERE a.entity='errorAnalyses' AND a.observation_id=o.id
                AND json_extract(a.json,'$.lexicalKey') IN (${placeholders})
                AND NOT EXISTS (
                  SELECT 1 FROM state_rows newer
                  WHERE newer.entity='errorAnalyses' AND newer.observation_id=a.observation_id
                    AND json_extract(newer.json,'$.version')>json_extract(a.json,'$.version')
                )
            )
          )
        ORDER BY o.position`,
      learnerId,
      learnerId,
      ...batch,
      ...batch,
    );
  }
}

function latestAnalysisHasLabelSql(field: 'formLabels' | 'causeLabels', status: string): string {
  return `EXISTS (
    SELECT 1 FROM state_rows a
    WHERE a.entity='errorAnalyses' AND a.observation_id=o.id
      AND NOT EXISTS (
        SELECT 1 FROM state_rows newer
        WHERE newer.entity='errorAnalyses' AND newer.observation_id=a.observation_id
          AND json_extract(newer.json,'$.version')>json_extract(a.json,'$.version')
      )
      AND EXISTS (
        SELECT 1 FROM json_each(a.json,'$.${field}') label
        WHERE json_extract(label.value,'$.tag')=? AND ${status}
      )
  )`;
}

export function loadDueReviewsQuery(builder: StateSelectionBuilder, query: DueReviewsQuery): void {
  const parameters: Array<string | number> = [query.learnerId, query.learnerId, query.now];
  let cardCondition = '';
  if (query.cardIds !== undefined) {
    if (query.cardIds.length === 0) return;
    cardCondition = ` AND card.id IN (${query.cardIds.map(() => '?').join(',')})`;
    parameters.push(...query.cardIds);
  }
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100)
    throw new Error('复习队列limit必须为1到100的整数');
  parameters.push(query.limit);
  const dueCards = builder.select(
    'reviewCards',
    `SELECT card.* FROM state_rows card
      JOIN state_rows item ON item.entity='learningItems'
        AND item.id=card.learning_item_id AND item.learner_id=?
      WHERE card.entity='reviewCards' AND card.learner_id=?
        AND json_extract(card.json,'$.status') NOT IN ('suspended','archived')
        AND json_extract(card.json,'$.archivedAt') IS NULL
        AND json_extract(card.json,'$.dueAt')<=?${cardCondition}
        AND json_extract(item.json,'$.archivedAt') IS NULL
        AND COALESCE(json_extract(item.json,'$.paused'),0)=0
      ORDER BY json_extract(card.json,'$.dueAt'),card.position LIMIT ?`,
    ...parameters,
  );
  const cardIds = dueCards.map((row) => row.id);
  selectReviewCards(builder, cardIds, false, false);
  selectPendingReviewAttempts(builder, query.learnerId, cardIds);
}

function selectPendingReviewAttempts(
  builder: StateSelectionBuilder,
  learnerId: string,
  cardIds: readonly string[],
): void {
  if (cardIds.length === 0) return;
  builder.select(
    'reviewAttempts',
    `SELECT attempt.* FROM state_rows attempt
      JOIN state_rows card ON card.entity='reviewCards' AND card.id=attempt.card_id
      WHERE attempt.entity='reviewAttempts' AND attempt.learner_id=?
        AND card.learner_id=? AND attempt.card_id IN (${cardIds.map(() => '?').join(',')})
        AND json_extract(attempt.json,'$.cardVersion')=json_extract(card.json,'$.version')
        AND NOT EXISTS (
          SELECT 1 FROM state_rows event
          WHERE event.entity='reviewEvents' AND event.review_attempt_id=attempt.id
        )
      ORDER BY attempt.position`,
    learnerId,
    learnerId,
    ...cardIds,
  );
}

function selectRecallCandidateAttempts(
  builder: StateSelectionBuilder,
  learnerId: string,
  after: string,
): void {
  builder.select(
    'attempts',
    `SELECT * FROM state_rows attempt
      WHERE attempt.entity='attempts' AND attempt.learner_id=?
        AND json_extract(attempt.json,'$.submittedAt')>?
        AND EXISTS (
          SELECT 1 FROM json_each(attempt.json,'$.outcomes') outcome
          WHERE json_extract(outcome.value,'$.isCorrect')=1
            AND json_extract(outcome.value,'$.state')='answered'
        )
      ORDER BY attempt.position`,
    learnerId,
    after,
  );
  const attempts = selectedRows(builder, 'attempts');
  const versionIds = new Set<string>();
  const blankIds = new Set<string>();
  const segmentIds = new Set<string>();
  for (const row of attempts) {
    if (row.exercise_version_id) versionIds.add(row.exercise_version_id);
    if (row.segment_id) segmentIds.add(row.segment_id);
    const attempt = rowObject(row, '作答记录');
    if (!Array.isArray(attempt.outcomes)) throw new Error(`作答结果格式无效：${row.id}`);
    for (const outcome of attempt.outcomes) {
      if (!isRecord(outcome) || typeof outcome.blankId !== 'string')
        throw new Error(`作答空项格式无效：${row.id}`);
      blankIds.add(outcome.blankId);
    }
  }
  builder.selectIds('blanks', blankIds);
  for (const row of selectedRows(builder, 'blanks'))
    if (row.segment_id) segmentIds.add(row.segment_id);
  builder.selectIds('segments', segmentIds);
  selectExerciseVersionMetadata(builder, versionIds);
}

function selectRecallCandidateReviewAttempts(
  builder: StateSelectionBuilder,
  learnerId: string,
  after: string,
): void {
  builder.select(
    'reviewAttempts',
    `SELECT * FROM state_rows
      WHERE entity='reviewAttempts' AND learner_id=?
        AND json_extract(json,'$.isCorrect')=1
        AND json_extract(json,'$.observedAt')>?
      ORDER BY position`,
    learnerId,
    after,
  );
  const cardIds = [
    ...new Set(
      selectedRows(builder, 'reviewAttempts')
        .map((row) => row.card_id)
        .filter(isString),
    ),
  ];
  if (cardIds.length) selectReviewCards(builder, cardIds, false, false);
}

function isString(value: string | null): value is string {
  return value !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
