import type { ErrorGroup, ErrorGroupQuery } from '@listening/contracts';
import type { ErrorGroupBatchQuery, LinguisticAnalyzerPort } from '@listening/domain';
import type { DatabaseSync } from 'node:sqlite';
import type { DerivedDefinition, StateRowChange } from '@listening/storage';
import { deleteTarget, readCurrentTargets, readStoredTargets, writeTarget } from './targets.js';
import {
  clearSuccesses,
  mergeSourceIds,
  refreshSuccesses,
  sourcesForRelatedIds,
  sourcesForTargets,
} from './successes.js';
import { successfulBlankIdsForSources, type SuccessSourceIds } from './source-references.js';
import { readIndexedErrorGroups } from './groups.js';
import { batches } from './batches.js';
import { TARGET_EVIDENCE_ANALYZER_VERSION } from '../target-evidence.js';

export interface RuntimeHistoryIndex {
  getGroups(db: DatabaseSync, query: ErrorGroupQuery): ErrorGroup[];
  getGroupsForKeys(db: DatabaseSync, learnerId: string, keys: readonly string[]): ErrorGroup[];
}

type TargetRelation = 'segment_id' | 'exercise_version_id' | 'revision_id';
type SuccessRelation = 'segment_id' | 'version_id' | 'revision_id' | 'item_id' | 'card_id';

export function createHistoryIndex(): RuntimeHistoryIndex {
  return {
    getGroups(db, query) {
      return readIndexedErrorGroups(db, {
        learnerId: query.learnerId,
        kind: query.kind,
        key: query.key,
        includeInvalidated: query.includeInvalidated,
        includeDeleted: query.includeDeleted,
      });
    },
    getGroupsForKeys(db, learnerId, keys) {
      const query: ErrorGroupBatchQuery = { learnerId, kind: 'lexical_item', keys };
      return readIndexedErrorGroups(db, query);
    },
  };
}

export function createHistoryDefinition(analyzer: LinguisticAnalyzerPort): DerivedDefinition {
  return {
    name: 'history',
    version: TARGET_EVIDENCE_ANALYZER_VERSION,
    dependencies: [
      'attempts',
      'reviewAttempts',
      'blanks',
      'segments',
      'exerciseVersions',
      'materialRevisions',
      'learningItems',
      'reviewCards',
    ],
    after: ['target_evidence'],
    clear(db) {
      requireTransaction(db);
      clearSuccesses(db);
      db.prepare('DELETE FROM history_targets').run();
    },
    apply(db, changes) {
      requireTransaction(db);
      applyHistoryChanges(db, analyzer, changes);
    },
    rebuildBatch(db, cursor, limit) {
      requireTransaction(db);
      return rebuildHistoryBatch(db, analyzer, cursor, limit);
    },
  };
}

function applyHistoryChanges(
  db: DatabaseSync,
  analyzer: LinguisticAnalyzerPort,
  changes: readonly StateRowChange[],
): void {
  if (changes.length === 0) return;
  const targetIds = collectAffectedTargetIds(db, changes);
  const sourceIds: SuccessSourceIds = { dictation: new Set(), review: new Set() };
  mergeSourceIds(sourceIds, sourcesForTargets(db, [...targetIds]));
  collectRelatedSourceIds(db, changes, sourceIds);
  const priorSuccessTargetIds = readSuccessTargetIdsBySources(db, sourceIds);
  const currentSuccessBlankIds = successfulBlankIdsForSources(db, sourceIds);
  for (const blankId of currentSuccessBlankIds) targetIds.add(blankId);

  const targetIdsBefore = readStoredTargets(db, [...targetIds]);
  const projectionIds = new Set([
    ...targetIdsBefore.map((target) => target.blankId),
    ...currentSuccessBlankIds,
  ]);
  const availableTargets = readCurrentTargets(db, analyzer, [...targetIds]);
  const currentTargets = new Map(
    availableTargets
      .filter((target) => projectionIds.has(target.blankId))
      .map((target) => [target.blankId, target]),
  );
  const previousTargets = new Map(targetIdsBefore.map((target) => [target.blankId, target]));
  const changedTargetIds = new Set<string>();
  for (const blankId of projectionIds) {
    const previous = previousTargets.get(blankId);
    const current = currentTargets.get(blankId);
    if (!current) {
      if (previous) {
        deleteTarget(db, blankId);
        changedTargetIds.add(blankId);
      }
    } else if (!previous || current.signature !== previous.signature) {
      writeTarget(db, current);
      changedTargetIds.add(blankId);
    }
  }

  if (changedTargetIds.size)
    mergeSourceIds(sourceIds, sourcesForTargets(db, [...changedTargetIds]));
  refreshSuccesses(db, sourceIds);
  for (const blankId of [...priorSuccessTargetIds, ...changedTargetIds]) {
    const remaining = db
      .prepare('SELECT 1 AS found FROM history_successes WHERE blank_id=? LIMIT 1')
      .get(blankId);
    if (remaining === undefined) deleteTarget(db, blankId);
  }
}

function readSuccessTargetIdsBySources(db: DatabaseSync, sourceIds: SuccessSourceIds): Set<string> {
  const result = new Set<string>();
  for (const [source, ids] of [
    ['dictation', sourceIds.dictation],
    ['review', sourceIds.review],
  ] as const) {
    for (const batch of batches([...ids], 300)) {
      if (batch.length === 0) continue;
      const rows = db
        .prepare(
          `SELECT DISTINCT blank_id FROM history_successes
          WHERE source=? AND source_id IN (${batch.map(() => '?').join(',')})`,
        )
        .all(source, ...batch);
      for (const row of rows) {
        if (!isRecord(row) || typeof row.blank_id !== 'string')
          throw new Error('历史索引目标引用无效');
        result.add(row.blank_id);
      }
    }
  }
  return result;
}

function rebuildHistoryBatch(
  db: DatabaseSync,
  analyzer: LinguisticAnalyzerPort,
  cursor: string | null,
  limit: number,
): { cursor: string | null; processed: number; total: number; done: boolean } {
  const position = parseHistoryCursor(cursor);
  const total = historySourceCount(db);
  let processed = 0;
  let nextCursor: string | null = cursor;

  if (position.entity === 'attempts') {
    const ids = readSourceBatch(db, 'attempts', position.id, limit);
    if (ids.length > 0) {
      rebuildHistorySources(db, analyzer, { dictation: new Set(ids), review: new Set() });
      processed += ids.length;
      nextCursor = encodeHistoryCursor('attempts', ids.at(-1)!);
    }
    if (ids.length === limit) return { cursor: nextCursor, processed, total, done: false };
    position.entity = 'reviewAttempts';
    position.id = '';
  }

  const remaining = limit - processed;
  const reviewIds = readSourceBatch(db, 'reviewAttempts', position.id, remaining);
  if (reviewIds.length > 0) {
    rebuildHistorySources(db, analyzer, { dictation: new Set(), review: new Set(reviewIds) });
    processed += reviewIds.length;
    nextCursor = encodeHistoryCursor('reviewAttempts', reviewIds.at(-1)!);
  }
  return {
    cursor: nextCursor,
    processed,
    total,
    done: reviewIds.length < remaining,
  };
}

function rebuildHistorySources(
  db: DatabaseSync,
  analyzer: LinguisticAnalyzerPort,
  sourceIds: SuccessSourceIds,
): void {
  const blankIds = successfulBlankIdsForSources(db, sourceIds);
  for (const target of readCurrentTargets(db, analyzer, [...blankIds])) writeTarget(db, target);
  refreshSuccesses(db, sourceIds);
}

function readSourceBatch(
  db: DatabaseSync,
  entity: 'attempts' | 'reviewAttempts',
  cursor: string,
  limit: number,
): string[] {
  const rows = db
    .prepare('SELECT id FROM state_rows WHERE entity=? AND id>? ORDER BY id LIMIT ?')
    .all(entity, cursor, limit);
  return rows.map((row) => {
    if (!isRecord(row) || typeof row.id !== 'string') throw new Error('历史索引来源标识无效');
    return row.id;
  });
}

function historySourceCount(db: DatabaseSync): number {
  const result = db
    .prepare(
      "SELECT count(*) AS total FROM state_rows WHERE entity IN ('attempts','reviewAttempts')",
    )
    .get();
  if (!isRecord(result) || typeof result.total !== 'number') throw new Error('历史索引总数无效');
  return result.total;
}

function encodeHistoryCursor(entity: 'attempts' | 'reviewAttempts', id: string): string {
  return JSON.stringify([entity, id]);
}

function parseHistoryCursor(cursor: string | null): {
  entity: 'attempts' | 'reviewAttempts';
  id: string;
} {
  if (cursor === null) return { entity: 'attempts', id: '' };
  let value: unknown;
  try {
    value = JSON.parse(cursor);
  } catch (error) {
    throw new Error('历史索引游标无效', { cause: error });
  }
  if (
    !Array.isArray(value) ||
    (value[0] !== 'attempts' && value[0] !== 'reviewAttempts') ||
    typeof value[1] !== 'string'
  )
    throw new Error('历史索引游标无效');
  return { entity: value[0], id: value[1] };
}

function collectAffectedTargetIds(
  db: DatabaseSync,
  changes: readonly StateRowChange[],
): Set<string> {
  const targetIds = new Set<string>();
  const segmentIds = new Set<string>();
  const versionIds = new Set<string>();
  const revisionIds = new Set<string>();
  for (const change of changes) {
    const rows = [change.previous, change.current].filter(isRow);
    const entity = rows[0]?.entity;
    if (entity === 'blanks') for (const row of rows) targetIds.add(row.id);
    if (entity === 'segments') for (const row of rows) segmentIds.add(row.id);
    if (entity === 'exerciseVersions') {
      for (const row of rows) {
        versionIds.add(row.id);
        if (row.revision_id) revisionIds.add(row.revision_id);
      }
    }
    if (entity === 'materialRevisions') for (const row of rows) revisionIds.add(row.id);
  }

  addTargetIdsByRelation(db, 'segment_id', segmentIds, targetIds);
  addCurrentBlankIdsByRelation(db, 'segment_id', segmentIds, targetIds);
  addTargetIdsByRelation(db, 'exercise_version_id', versionIds, targetIds);
  addCurrentBlankIdsByRelation(db, 'exercise_version_id', versionIds, targetIds);
  addTargetIdsByRelation(db, 'revision_id', revisionIds, targetIds);

  const currentVersionIds = selectIdsByRelation(db, 'exerciseVersions', 'revision_id', revisionIds);
  const currentVersionIdSet = new Set(currentVersionIds);
  for (const id of currentVersionIdSet) versionIds.add(id);
  addTargetIdsByRelation(db, 'exercise_version_id', currentVersionIdSet, targetIds);
  addCurrentBlankIdsByRelation(db, 'exercise_version_id', currentVersionIdSet, targetIds);
  return targetIds;
}

function collectRelatedSourceIds(
  db: DatabaseSync,
  changes: readonly StateRowChange[],
  sourceIds: SuccessSourceIds,
): void {
  const relationIds = new Map<SuccessRelation, Set<string>>(
    (['segment_id', 'version_id', 'revision_id', 'item_id', 'card_id'] as const).map((column) => [
      column,
      new Set<string>(),
    ]),
  );
  for (const change of changes) {
    const rows = [change.previous, change.current].filter(isRow);
    const entity = rows[0]?.entity;
    for (const row of rows) {
      if (entity === 'segments') relationIds.get('segment_id')?.add(row.id);
      if (entity === 'exerciseVersions') relationIds.get('version_id')?.add(row.id);
      if (entity === 'materialRevisions') relationIds.get('revision_id')?.add(row.id);
      if (entity === 'learningItems') relationIds.get('item_id')?.add(row.id);
      if (entity === 'reviewCards') relationIds.get('card_id')?.add(row.id);
      if (entity === 'attempts') sourceIds.dictation.add(row.id);
      if (entity === 'reviewAttempts') sourceIds.review.add(row.id);
    }
  }
  for (const [column, ids] of relationIds)
    mergeSourceIds(sourceIds, sourcesForRelatedIds(db, column, [...ids]));
}

function addTargetIdsByRelation(
  db: DatabaseSync,
  relation: TargetRelation,
  ids: ReadonlySet<string>,
  targetIds: Set<string>,
): void {
  for (const id of selectIdsByRelation(db, 'history_targets', relation, ids)) targetIds.add(id);
}

function addCurrentBlankIdsByRelation(
  db: DatabaseSync,
  relation: TargetRelation,
  ids: ReadonlySet<string>,
  targetIds: Set<string>,
): void {
  for (const id of selectIdsByRelation(db, 'blanks', relation, ids)) targetIds.add(id);
}

function selectIdsByRelation(
  db: DatabaseSync,
  entity: 'history_targets' | 'blanks' | 'exerciseVersions',
  relation: TargetRelation,
  ids: ReadonlySet<string>,
): string[] {
  const result: string[] = [];
  for (const batch of batches([...ids], 300)) {
    if (batch.length === 0) continue;
    const column = entity === 'history_targets' ? historyTargetColumn(relation) : relation;
    const idColumn = entity === 'history_targets' ? 'blank_id' : 'id';
    const source = entity === 'history_targets' ? 'history_targets' : 'state_rows';
    const entityFilter = entity === 'history_targets' ? '' : 'entity=? AND ';
    const rows = db
      .prepare(
        `SELECT ${idColumn} AS id FROM ${source}
        WHERE ${entityFilter}${column} IN (${batch.map(() => '?').join(',')})`,
      )
      .all(...(entity === 'history_targets' ? batch : [entity, ...batch]));
    for (const row of rows) {
      if (typeof row.id !== 'string') throw new Error('错题索引关联标识格式无效');
      result.push(row.id);
    }
  }
  return result;
}

function historyTargetColumn(
  relation: TargetRelation,
): 'segment_id' | 'version_id' | 'revision_id' {
  if (relation === 'segment_id') return 'segment_id';
  if (relation === 'exercise_version_id') return 'version_id';
  return 'revision_id';
}

function requireTransaction(db: DatabaseSync): void {
  if (!db.isTransaction) throw new Error('错题成功证据索引必须处于SQLite事务中');
}

function isRow(value: StateRowChange['current']): value is NonNullable<StateRowChange['current']> {
  return value !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
