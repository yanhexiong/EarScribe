import { batches } from './batches.js';
import type { StateQuery } from '@listening/contracts';
import type { StateSelectionBuilder } from './state-selection.js';
import { rowObject, selectExerciseVersionMetadata, selectedRows } from './query-scope-state.js';

type StatisticsQuery = Extract<StateQuery, { aggregate: 'statistics' }>;

export function loadStatisticsQuery(builder: StateSelectionBuilder, query: StatisticsQuery): void {
  const conditions = ["entity='attempts'", 'learner_id=?'];
  const parameters: Array<string | number> = [query.learnerId];
  if (query.from !== undefined) {
    conditions.push("json_extract(json,'$.submittedAt')>=?");
    parameters.push(query.from);
  }
  if (query.to !== undefined) {
    conditions.push("json_extract(json,'$.submittedAt')<=?");
    parameters.push(query.to);
  }
  builder.select(
    'attempts',
    `SELECT * FROM state_rows WHERE ${conditions.join(' AND ')} ORDER BY position`,
    ...parameters,
  );
  const attempts = selectedRows(builder, 'attempts');

  const attemptConditions = ["entity='attempts'", 'learner_id=?'];
  const attemptParameters: Array<string | number> = [query.learnerId];
  if (query.from !== undefined) {
    attemptConditions.push("json_extract(json,'$.submittedAt')>=?");
    attemptParameters.push(query.from);
  }
  if (query.to !== undefined) {
    attemptConditions.push("json_extract(json,'$.submittedAt')<=?");
    attemptParameters.push(query.to);
  }
  builder.select(
    'errorObservations',
    `SELECT * FROM state_rows
      WHERE entity='errorObservations' AND learner_id=?
        AND json_extract(json,'$.invalidatedAt') IS NOT NULL
        AND attempt_id IN (SELECT id FROM state_rows WHERE ${attemptConditions.join(' AND ')})
      ORDER BY position`,
    query.learnerId,
    ...attemptParameters,
  );
  const activeConditions = [
    "entity='errorObservations'",
    'learner_id=?',
    "json_extract(json,'$.invalidatedAt') IS NULL",
    "json_extract(json,'$.deletedAt') IS NULL",
  ];
  const activeParameters: Array<string | number> = [query.learnerId];
  if (query.from !== undefined) {
    activeConditions.push("json_extract(json,'$.observedAt')>=?");
    activeParameters.push(query.from);
  }
  if (query.to !== undefined) {
    activeConditions.push("json_extract(json,'$.observedAt')<=?");
    activeParameters.push(query.to);
  }
  builder.select(
    'errorObservations',
    `SELECT * FROM state_rows WHERE ${activeConditions.join(' AND ')} ORDER BY position`,
    ...activeParameters,
  );

  const observationIds = selectedRows(builder, 'errorObservations').map((row) => row.id);
  for (const batch of batches(observationIds, 400)) {
    const placeholders = batch.map(() => '?').join(',');
    if (batch.length === 0) continue;
    builder.select(
      'errorAnalyses',
      `SELECT analysis.* FROM state_rows analysis
        WHERE analysis.entity='errorAnalyses'
          AND analysis.observation_id IN (${placeholders})
          AND NOT EXISTS (
            SELECT 1 FROM state_rows newer
            WHERE newer.entity='errorAnalyses'
              AND newer.observation_id=analysis.observation_id
              AND json_extract(newer.json,'$.version')>json_extract(analysis.json,'$.version')
          )
        ORDER BY analysis.position`,
      ...batch,
    );
  }

  const blankIds = new Set<string>();
  const segmentIds = new Set<string>();
  const versionIds = new Set<string>();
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

  builder.select(
    'reviewCards',
    `SELECT * FROM state_rows
      WHERE entity='reviewCards' AND learner_id=?
        AND json_extract(json,'$.status') NOT IN ('suspended','archived')
        AND json_extract(json,'$.dueAt')<=?
      ORDER BY position`,
    query.learnerId,
    query.now,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
