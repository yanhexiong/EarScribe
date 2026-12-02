import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { ErrorFormTag, LearningCauseTag, StatsQuery } from '@listening/contracts';

export interface StatisticsReadProjection {
  submittedBlankCount: number;
  correctBlankCount: number;
  unansweredBlankCount: number;
  distinctErrorObservationCount: number;
  dueReviewCount: number;
  errorFormCounts: Partial<Record<ErrorFormTag, number>>;
  causeCounts: Partial<Record<LearningCauseTag, number>>;
  errorFormOpportunityCounts: Partial<Record<ErrorFormTag, number>>;
}

interface QueryStatements {
  outcomes: StatementSync;
  observations: StatementSync;
  dueReviews: StatementSync;
}

const statementsByDatabase = new WeakMap<DatabaseSync, Map<string, QueryStatements>>();

/** Reads the compact attempt projection and history counts without loading entity arrays. */
export function createSqliteStatisticsReadModel(db: DatabaseSync) {
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS statistics_invalidations (
      source_id TEXT NOT NULL,
      blank_id TEXT NOT NULL,
      PRIMARY KEY(source_id,blank_id)
    ) WITHOUT ROWID
  `);
  const clearInvalidations = db.prepare('DELETE FROM temp.statistics_invalidations');
  const loadInvalidations = db.prepare(`
    INSERT OR IGNORE INTO temp.statistics_invalidations(source_id,blank_id)
    SELECT
      COALESCE(attempt_id,review_attempt_id,'undefined'),
      COALESCE(json_extract(json,'$.blankId'),'undefined')
    FROM state_rows
    WHERE entity='errorObservations' AND learner_id=?
      AND (
        json_type(json,'$.invalidatedAt') IS NULL
        OR json_extract(json,'$.invalidatedAt') IS NOT NULL
      )
  `);
  return {
    load(query: StatsQuery, now: string): StatisticsReadProjection {
      clearInvalidations.run();
      loadInvalidations.run(query.learnerId);
      const statements = statementsFor(db, query.from !== undefined, query.to !== undefined);
      const outcomeRows = statements.outcomes.all(query.learnerId, ...dateParameters(query));
      const outcomeCounts = decodeOutcomeCounts(outcomeRows);
      const observationRows = statements.observations.all(
        query.learnerId,
        ...dateParameters(query),
      );
      const dueReviewRow = statements.dueReviews.get(query.learnerId, now);

      return {
        ...outcomeCounts,
        ...decodeObservationCounts(observationRows),
        dueReviewCount: readCount(readColumn(dueReviewRow, 'count'), '待复习数量'),
      };
    },
  };
}

function statementsFor(db: DatabaseSync, hasFrom: boolean, hasTo: boolean): QueryStatements {
  const key = `${Number(hasFrom)}${Number(hasTo)}`;
  let statements = statementsByDatabase.get(db)?.get(key);
  if (statements) return statements;

  const cache = statementsByDatabase.get(db) ?? new Map<string, QueryStatements>();
  const attemptDateConditions: string[] = [];
  if (hasFrom) attemptDateConditions.push('outcome.submitted_at>=?');
  if (hasTo) attemptDateConditions.push('outcome.submitted_at<=?');
  const attemptDateFilter = attemptDateConditions.length
    ? `AND ${attemptDateConditions.join(' AND ')}`
    : '';
  const observationDateConditions: string[] = [];
  if (hasFrom) observationDateConditions.push("json_extract(observation.json,'$.observedAt')>=?");
  if (hasTo) observationDateConditions.push("json_extract(observation.json,'$.observedAt')<=?");
  const observationDateFilter = observationDateConditions.length
    ? `AND ${observationDateConditions.join(' AND ')}`
    : '';

  statements = {
    outcomes: db.prepare(`
      SELECT outcome.form_tag,COUNT(*) AS outcome_count,
        SUM(CASE WHEN outcome.is_correct=1 THEN 1 ELSE 0 END) AS correct_count,
        SUM(CASE
          WHEN outcome.is_correct=1 THEN 0
          WHEN outcome.state<>'answered' THEN 1
          ELSE 0
        END) AS unanswered_count
      FROM statistics_attempt_outcomes outcome
      WHERE outcome.learner_id=? ${attemptDateFilter}
        AND NOT EXISTS (
          SELECT 1 FROM temp.statistics_invalidations invalidation
          WHERE invalidation.source_id=outcome.attempt_id
            AND invalidation.blank_id=outcome.blank_id
        )
      GROUP BY outcome.form_tag
    `),
    observations: db.prepare(`
      WITH active AS (
        SELECT observation.id, observation.attempt_id, observation.review_attempt_id, observation.json
        FROM state_rows observation
        WHERE observation.entity='errorObservations' AND observation.learner_id=?
          AND json_type(observation.json,'$.invalidatedAt')='null'
          AND json_extract(observation.json,'$.deletedAt') IS NULL
          ${observationDateFilter}
      ), latest AS (
        SELECT analysis.observation_id, analysis.position, analysis.json
        FROM state_rows analysis
        JOIN active ON active.id=analysis.observation_id
        WHERE analysis.entity='errorAnalyses'
          AND NOT EXISTS (
            SELECT 1 FROM state_rows newer
            WHERE newer.entity='errorAnalyses'
              AND newer.observation_id=analysis.observation_id
              AND (
                json_extract(newer.json,'$.version')>json_extract(analysis.json,'$.version')
                OR (
                  json_extract(newer.json,'$.version')=json_extract(analysis.json,'$.version')
                  AND newer.position<analysis.position
                )
              )
          )
      ), labels AS (
        SELECT 'form' AS kind,
          latest.observation_id,
          json_extract(label.value,'$.tag') AS tag
        FROM latest CROSS JOIN json_each(latest.json,'$.formLabels') label
        WHERE COALESCE(json_extract(label.value,'$.status'),'undefined')<>'rejected'
        UNION
        SELECT 'cause' AS kind,
          latest.observation_id,
          json_extract(label.value,'$.tag') AS tag
        FROM latest CROSS JOIN json_each(latest.json,'$.causeLabels') label
        WHERE json_extract(label.value,'$.status')='confirmed'
      )
      SELECT 'observation' AS kind, '' AS tag,
        COUNT(DISTINCT
          COALESCE(active.attempt_id,active.review_attempt_id,'undefined') || ':' ||
          COALESCE(json_extract(active.json,'$.blankId'),'undefined')
        ) AS count
      FROM active
      UNION ALL
      SELECT labels.kind, labels.tag, COUNT(DISTINCT labels.observation_id) AS count
      FROM labels
      GROUP BY labels.kind, labels.tag
      ORDER BY kind, tag
    `),
    dueReviews: db.prepare(`
      SELECT COUNT(*) AS count FROM state_rows
      WHERE entity='reviewCards' AND learner_id=?
        AND COALESCE(json_extract(json,'$.status'),'undefined') NOT IN ('suspended','archived')
        AND json_extract(json,'$.dueAt')<=?
    `),
  };
  cache.set(key, statements);
  statementsByDatabase.set(db, cache);
  return statements;
}

function dateParameters(query: StatsQuery): string[] {
  const values: string[] = [];
  if (query.from !== undefined) values.push(query.from);
  if (query.to !== undefined) values.push(query.to);
  return values;
}

function decodeOutcomeCounts(
  values: unknown[],
): Pick<
  StatisticsReadProjection,
  | 'submittedBlankCount'
  | 'correctBlankCount'
  | 'unansweredBlankCount'
  | 'errorFormOpportunityCounts'
> {
  let submittedBlankCount = 0;
  let correctBlankCount = 0;
  let unansweredBlankCount = 0;
  const errorFormOpportunityCounts: Partial<Record<ErrorFormTag, number>> = {};
  for (const value of values) {
    const count = readCount(readColumn(value, 'outcome_count'), '答题数量');
    submittedBlankCount += count;
    correctBlankCount += readCount(readColumn(value, 'correct_count'), '正确数量');
    unansweredBlankCount += readCount(readColumn(value, 'unanswered_count'), '未作答数量');
    const tag = readNullableString(readColumn(value, 'form_tag'), '目标错误形式');
    if (tag !== null) errorFormOpportunityCounts[readExpectedOpportunityTag(tag)] = count;
  }
  return {
    submittedBlankCount,
    correctBlankCount,
    unansweredBlankCount,
    errorFormOpportunityCounts,
  };
}

function decodeObservationCounts(
  values: unknown[],
): Pick<
  StatisticsReadProjection,
  'distinctErrorObservationCount' | 'errorFormCounts' | 'causeCounts'
> {
  const errorFormCounts: Partial<Record<ErrorFormTag, number>> = {};
  const causeCounts: Partial<Record<LearningCauseTag, number>> = {};
  let distinctErrorObservationCount = 0;
  for (const value of values) {
    const kind = readString(readColumn(value, 'kind'), '统计类别');
    const count = readCount(readColumn(value, 'count'), '统计数量');
    if (kind === 'observation') {
      distinctErrorObservationCount = count;
      continue;
    }
    const tag = readString(readColumn(value, 'tag'), '统计标签');
    if (kind === 'form') errorFormCounts[readErrorFormTag(tag)] = count;
    else if (kind === 'cause') causeCounts[readLearningCauseTag(tag)] = count;
    else throw new Error(`统计类别无效：${kind}`);
  }
  return { distinctErrorObservationCount, errorFormCounts, causeCounts };
}

function readColumn(value: unknown, key: string): unknown {
  if (!isRecord(value)) throw new Error('统计查询结果无效');
  return value[key];
}

function readString(value: unknown, label: string): string {
  if (typeof value === 'string') return value;
  throw new Error(`统计查询中的${label}无效`);
}

function readNullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  throw new Error(`统计查询中的${label}无效`);
}

function readCount(value: unknown, label: string): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'bigint' && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  throw new Error(`统计查询中的${label}无效`);
}

function readExpectedOpportunityTag(
  value: string,
): 'noun_plural_omission' | 'verb_inflection_difference' {
  if (value === 'noun_plural_omission' || value === 'verb_inflection_difference') return value;
  throw new Error(`统计目标形式标签无效：${value}`);
}

function readErrorFormTag(value: string): ErrorFormTag {
  switch (value) {
    case 'unanswered':
    case 'noun_plural_omission':
    case 'verb_inflection_difference':
    case 'other_inflection_difference':
    case 'spelling_difference_candidate':
    case 'wrong_word':
    case 'phrase_omission':
    case 'phrase_partial_mismatch':
    case 'undetermined':
      return value;
    default:
      throw new Error(`错误形式标签无效：${value}`);
  }
}

function readLearningCauseTag(value: string): LearningCauseTag {
  switch (value) {
    case 'unknown_word_or_sense':
    case 'known_but_unheard':
    case 'spelling_not_mastered':
    case 'grammar_not_noticed_or_mastered':
    case 'typing_slip':
    case 'uncertain':
      return value;
    default:
      throw new Error(`学习原因标签无效：${value}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
