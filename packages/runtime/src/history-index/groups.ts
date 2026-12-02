import type { ErrorGroupKind } from '@listening/contracts';
import {
  aggregateIndexedErrorHistory,
  normalizeGroupKey,
  type ErrorGroupBatchQuery,
  type IndexedErrorCorrection,
  type IndexedErrorMembership,
  type IndexedHistorySuccess,
} from '@listening/domain';
import type { DatabaseSync } from 'node:sqlite';
import { contextKey } from '@listening/domain';
import { batches } from './batches.js';

interface RequestedGroup {
  kind: 'lexical_item' | 'error_form';
  key: string;
  lastObservedAt: string;
}

export function readIndexedErrorGroups(db: DatabaseSync, query: ErrorGroupBatchQuery) {
  const memberships = readMemberships(db, query);
  const corrections = readCorrections(db, query);
  const targets = requestedSuccessGroups(memberships, query);
  const successes = readIndexedSuccesses(db, query.learnerId, targets);
  return aggregateIndexedErrorHistory(memberships, corrections, successes, query);
}

function readMemberships(db: DatabaseSync, query: ErrorGroupBatchQuery): IndexedErrorMembership[] {
  const where = ["o.entity='errorObservations'", 'o.learner_id=?'];
  if (!query.includeInvalidated) where.push("json_extract(o.json,'$.invalidatedAt') IS NULL");
  if (!query.includeDeleted) where.push("json_extract(o.json,'$.deletedAt') IS NULL");

  const rows = db
    .prepare(
      `WITH latest_analysis AS (
        SELECT analysis.observation_id,analysis.json
        FROM state_rows analysis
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
      ), eligible_observations AS MATERIALIZED (
        SELECT o.id AS observation_id,o.learner_id,o.position,o.attempt_id,
          json_extract(o.json,'$.observedAt') AS observed_at,
          json_extract(o.json,'$.source') AS source,
          json_extract(o.json,'$.context.materialId') AS material_id,
          json_extract(o.json,'$.context.segmentId') AS segment_id,
          json_extract(o.json,'$.context.blankStartOffset') AS blank_start,
          json_extract(o.json,'$.context.blankEndOffset') AS blank_end,
          COALESCE(
            NULLIF(json_extract(analysis.json,'$.lexicalKey'),''),
            NULLIF(json_extract(item.json,'$.lexicalKey'),''),
            json_extract(o.json,'$.canonicalAnswer')
          ) AS lexical_key,
          analysis.json AS analysis_json
        FROM state_rows o
        LEFT JOIN latest_analysis analysis ON analysis.observation_id=o.id
        LEFT JOIN state_rows item ON item.entity='learningItems' AND item.id=o.learning_item_id
        WHERE ${where.join(' AND ')}
      ), memberships AS (
        SELECT observation_id,learner_id,position,attempt_id,observed_at,source,
          material_id,segment_id,blank_start,blank_end,'lexical_item' AS kind,
          lexical_key AS group_key,0 AS membership_order,NULL AS partial
        FROM eligible_observations
        UNION ALL
        SELECT observation_id,learner_id,position,attempt_id,observed_at,source,
          material_id,segment_id,blank_start,blank_end,'error_form',
          json_extract(label.value,'$.tag'),1+CAST(label.key AS INTEGER),
          json_extract(label.value,'$.tag')='undetermined'
        FROM eligible_observations
        JOIN json_each(analysis_json,'$.formLabels') label
        WHERE COALESCE(json_extract(label.value,'$.status'),'')<>'rejected'
        UNION ALL
        SELECT observation_id,learner_id,position,attempt_id,observed_at,source,
          material_id,segment_id,blank_start,blank_end,'learning_cause',
          json_extract(label.value,'$.tag'),1000000+CAST(label.key AS INTEGER),0
        FROM eligible_observations
        JOIN json_each(analysis_json,'$.causeLabels') label
        WHERE json_extract(label.value,'$.status')='confirmed'
      )
      SELECT observation_id,learner_id,attempt_id,observed_at,source,material_id,segment_id,
        blank_start,blank_end,kind,group_key,partial
      FROM memberships
      ORDER BY position,membership_order`,
    )
    .all(query.learnerId);

  return rows.map(decodeMembership);
}

function readCorrections(db: DatabaseSync, query: ErrorGroupBatchQuery): IndexedErrorCorrection[] {
  const conditions = ["observation.entity='errorObservations'", 'observation.learner_id=?'];
  if (!query.includeInvalidated)
    conditions.push("json_extract(observation.json,'$.invalidatedAt') IS NULL");
  if (!query.includeDeleted)
    conditions.push("json_extract(observation.json,'$.deletedAt') IS NULL");
  const rows = db
    .prepare(
      `SELECT DISTINCT observation.attempt_id,correction.id AS correction_id
      FROM state_rows correction CROSS JOIN state_rows observation
      WHERE correction.entity='attemptCorrections'
        AND correction.attempt_id=observation.attempt_id AND ${conditions.join(' AND ')}`,
    )
    .all(query.learnerId);
  return rows.map((row) => {
    if (typeof row.attempt_id !== 'string' || typeof row.correction_id !== 'string')
      throw new Error('错题订正索引行格式无效');
    return { attemptId: row.attempt_id, correctionId: row.correction_id };
  });
}

function requestedSuccessGroups(
  memberships: readonly IndexedErrorMembership[],
  query: ErrorGroupBatchQuery,
): RequestedGroup[] {
  const groups = new Map<string, RequestedGroup>();
  const selectedKeys = query.keys
    ? new Map<ErrorGroupKind, Set<string>>([
        [
          'lexical_item',
          new Set(query.keys.map((value) => normalizeGroupKey('lexical_item', value))),
        ],
        ['error_form', new Set(query.keys.map((value) => normalizeGroupKey('error_form', value)))],
      ])
    : undefined;
  for (const membership of memberships) {
    if (membership.kind !== 'lexical_item' && membership.kind !== 'error_form') continue;
    const key = normalizeGroupKey(membership.kind, membership.key);
    if (query.kind && query.kind !== membership.kind) continue;
    if (query.key && key !== normalizeGroupKey(membership.kind, query.key)) continue;
    if (selectedKeys && !selectedKeys.get(membership.kind)?.has(key)) continue;
    const id = JSON.stringify([membership.kind, key]);
    const current = groups.get(id);
    if (!current || membership.observedAt > current.lastObservedAt)
      groups.set(id, { kind: membership.kind, key, lastObservedAt: membership.observedAt });
  }
  return [...groups.values()];
}

function readIndexedSuccesses(
  db: DatabaseSync,
  learnerId: string,
  requested: readonly RequestedGroup[],
): IndexedHistorySuccess[] {
  const successes: IndexedHistorySuccess[] = [];
  for (const batch of batches(requested, 300)) {
    const parameters = batch.flatMap((group) => [group.kind, group.key, group.lastObservedAt]);
    for (const value of db
      .prepare(buildIndexedSuccessQuery(batch.length))
      .all(...parameters, learnerId))
      successes.push(decodeSuccess(value));
  }
  return successes;
}

export function buildIndexedSuccessQuery(requestedCount: number): string {
  if (!Number.isSafeInteger(requestedCount) || requestedCount <= 0)
    throw new Error('错题成功证据查询分组数量无效');
  const values = Array.from({ length: requestedCount }, () => '(?,?,?)').join(',');
  return `WITH requested(kind,key,last_observed_at) AS (VALUES ${values})
    SELECT success.source,success.source_id,success.learner_id,success.kind,success.key,
      success.observed_at,success.context_key
    FROM requested CROSS JOIN history_successes success
    WHERE success.learner_id=? AND success.kind=requested.kind AND success.key=requested.key
      AND success.observed_at>requested.last_observed_at`;
}

function decodeMembership(value: unknown): IndexedErrorMembership {
  if (!isRecord(value)) throw new Error('错题分组索引行格式无效');
  const observationId = stringField(value, 'observation_id');
  const learnerId = stringField(value, 'learner_id');
  const observedAt = stringField(value, 'observed_at');
  const source = value.source;
  const materialId = stringField(value, 'material_id');
  const segmentId = stringField(value, 'segment_id');
  const blankStart = integerField(value, 'blank_start');
  const blankEnd = integerField(value, 'blank_end');
  const kind = value.kind;
  const key = stringField(value, 'group_key');
  if (source !== 'dictation' && source !== 'review') throw new Error('错题观察来源无效');
  if (kind !== 'lexical_item' && kind !== 'error_form' && kind !== 'learning_cause')
    throw new Error('错题分组类型无效');
  const attemptId = nullableStringField(value, 'attempt_id');
  return {
    observationId,
    learnerId,
    kind,
    key,
    observedAt,
    source,
    contextKey: contextKey({
      materialId,
      segmentId,
      blankStartOffset: blankStart,
      blankEndOffset: blankEnd,
    }),
    attemptId,
  };
}

function decodeSuccess(value: unknown): IndexedHistorySuccess {
  if (!isRecord(value)) throw new Error('错题成功证据行格式无效');
  const source = value.source;
  const kind = value.kind;
  if (source !== 'dictation' && source !== 'review') throw new Error('成功证据来源无效');
  if (kind !== 'lexical_item' && kind !== 'error_form') throw new Error('成功证据分组类型无效');
  return {
    source,
    sourceId: stringField(value, 'source_id'),
    learnerId: stringField(value, 'learner_id'),
    kind,
    key: stringField(value, 'key'),
    observedAt: stringField(value, 'observed_at'),
    contextKey: nullableStringField(value, 'context_key'),
  };
}

function stringField(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value === 'string') return value;
  throw new Error(`错题索引字段 ${key} 格式无效`);
}

function nullableStringField(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value === 'string') return value;
  throw new Error(`错题索引字段 ${key} 格式无效`);
}

function integerField(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  throw new Error(`错题索引字段 ${key} 格式无效`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
