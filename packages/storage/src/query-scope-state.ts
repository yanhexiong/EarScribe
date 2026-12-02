import type { EntityId } from '@listening/contracts';
import type { StateSelectionBuilder } from './state-selection.js';
import { isJsonObject, parseJson, type JsonObject } from './state-json.js';
import type { NormalizedStateRow } from './state-codec.js';

export function selectLearnerRows(builder: StateSelectionBuilder, learnerId: EntityId): void {
  builder.selectIds('learners', [learnerId]);
}

export function selectedRows(
  builder: StateSelectionBuilder,
  entity: string,
): readonly NormalizedStateRow[] {
  return builder.entityRows(entity);
}

export function rowById(
  builder: StateSelectionBuilder,
  entity: string,
  id: EntityId,
): NormalizedStateRow | undefined {
  return builder.entityRow(entity, id);
}

export function rowObject(row: NormalizedStateRow, label = row.entity): JsonObject {
  const payload = parseJson(row.json, `${label}/${row.id}`);
  if (!isJsonObject(payload)) throw new Error(`数据库实体格式无效：${label}/${row.id}`);
  return payload;
}

export function stringAt(value: JsonObject, key: string): string | undefined {
  const field = value[key];
  if (field === undefined || field === null) return undefined;
  if (typeof field !== 'string') throw new Error(`数据库实体字段格式无效：${key}`);
  return field;
}

export function stringArrayAt(value: JsonObject, key: string): string[] {
  const field = value[key];
  if (!Array.isArray(field) || !field.every((entry) => typeof entry === 'string'))
    throw new Error(`数据库实体字段格式无效：${key}`);
  return field;
}

export function selectRevisions(
  builder: StateSelectionBuilder,
  revisionIds: Iterable<EntityId>,
): void {
  const requestedIds = new Set(revisionIds);
  selectRevisionMetadata(builder, requestedIds);
  const revisions = selectedRows(builder, 'materialRevisions');
  const ids = revisions.map((row) => row.id);
  if (requestedIds.size === 0) return;
  builder.selectRelations('segments', 'revision_id', ids);
  builder.selectRelations('translations', 'revision_id', ids);
  builder.selectRelations('exerciseVersions', 'revision_id', ids);
  const versions = selectedRows(builder, 'exerciseVersions');
  builder.selectRelations(
    'blanks',
    'exercise_version_id',
    versions.map((row) => row.id),
  );
}

export function selectExerciseVersions(
  builder: StateSelectionBuilder,
  versionIds: Iterable<EntityId>,
  includeSessions = false,
): void {
  selectExerciseVersionMetadata(builder, versionIds, includeSessions);
  const ids = [...new Set(versionIds)];
  const versions = ids.map((id) => rowById(builder, 'exerciseVersions', id)).filter(isRow);
  const segmentIds = new Set<string>();
  const blankIds = new Set<string>();
  for (const row of versions) {
    const version = rowObject(row, '练习版本');
    for (const id of stringArrayAt(version, 'segmentIds')) segmentIds.add(id);
    for (const id of stringArrayAt(version, 'blankIds')) blankIds.add(id);
  }
  builder.selectIds('segments', segmentIds);
  builder.selectIds('blanks', blankIds);
  for (const blank of selectedRows(builder, 'blanks'))
    if (blank.segment_id) segmentIds.add(blank.segment_id);
  builder.selectIds('segments', segmentIds);
}

export function selectExerciseVersionMetadata(
  builder: StateSelectionBuilder,
  versionIds: Iterable<EntityId>,
  includeSessions = false,
  includeRevisionMetadata = true,
): void {
  const ids = [...new Set(versionIds)];
  builder.selectIds('exerciseVersions', ids);
  const versions = ids.map((id) => rowById(builder, 'exerciseVersions', id)).filter(isRow);
  const exerciseIds = versions.map((row) => row.exercise_id).filter(isString);
  const revisionIds = versions.map((row) => row.revision_id).filter(isString);
  builder.selectIds('exercises', exerciseIds);
  if (includeRevisionMetadata) selectRevisionMetadata(builder, revisionIds);
  if (includeSessions) {
    builder.selectRelations('sessions', 'exercise_version_id', ids);
  }
}

export function selectRevisionMetadata(
  builder: StateSelectionBuilder,
  revisionIds: Iterable<EntityId>,
): void {
  const seen = new Set<string>();
  let pending = [...new Set(revisionIds)];
  while (pending.length) {
    const batch = pending.filter((id) => !seen.has(id));
    if (batch.length === 0) break;
    for (const id of batch) seen.add(id);
    builder.selectIds('materialRevisions', batch);
    pending = batch
      .map((id) => rowById(builder, 'materialRevisions', id)?.parent_id)
      .filter(isString)
      .filter((id) => !seen.has(id));
  }
  const all = [...selectedRows(builder, 'materialRevisions')];
  builder.selectIds('materials', all.map((row) => row.material_id).filter(isString));
}

export function selectSessions(
  builder: StateSelectionBuilder,
  sessionIds: Iterable<EntityId>,
): void {
  const ids = [...new Set(sessionIds)];
  builder.selectIds('sessions', ids);
  const sessions = ids.map((id) => rowById(builder, 'sessions', id)).filter(isRow);
  builder.selectRelations('sessionDrafts', 'session_id', ids);
  builder.selectRelations('attempts', 'session_id', ids);
  const attempts = selectedRows(builder, 'attempts');
  builder.selectRelations(
    'attemptCorrections',
    'attempt_id',
    attempts.map((row) => row.id),
  );
  const versionIds = sessions.map((row) => row.exercise_version_id).filter(isString);
  selectExerciseVersions(builder, versionIds);
}

export function selectObservations(
  builder: StateSelectionBuilder,
  observationIds: Iterable<EntityId>,
): void {
  const ids = [...new Set(observationIds)];
  builder.selectIds('errorObservations', ids);
  const observations = ids.map((id) => rowById(builder, 'errorObservations', id)).filter(isRow);
  builder.selectRelations('errorAnalyses', 'observation_id', ids);
  const itemIds = observations.map((row) => row.learning_item_id).filter(isString);
  selectLearningItems(builder, itemIds, true);
}

export function selectLearningItems(
  builder: StateSelectionBuilder,
  itemIds: Iterable<EntityId>,
  includeHistory = false,
  includeCards = true,
): void {
  const ids = [...new Set(itemIds)];
  builder.selectIds('learningItems', ids);
  const items = ids.map((id) => rowById(builder, 'learningItems', id)).filter(isRow);
  const versionIds = new Set<string>();
  const blankIds = new Set<string>();
  const segmentIds = new Set<string>();
  for (const row of items) {
    if (row.exercise_version_id) versionIds.add(row.exercise_version_id);
    const item = rowObject(row, '学习项');
    const blankId = stringAt(item, 'blankId');
    const segmentId = stringAt(item, 'segmentId');
    if (blankId) blankIds.add(blankId);
    if (segmentId) segmentIds.add(segmentId);
  }
  selectExerciseVersionMetadata(builder, versionIds);
  builder.selectIds('blanks', blankIds);
  builder.selectIds('segments', segmentIds);
  if (includeHistory && ids.length) {
    builder.selectRelations('errorObservations', 'learning_item_id', ids);
    const observations = selectedRows(builder, 'errorObservations');
    builder.selectRelations(
      'errorAnalyses',
      'observation_id',
      observations.map((row) => row.id),
    );
  }
  if (ids.length && includeCards) {
    builder.selectRelations('reviewCards', 'learning_item_id', ids);
  }
}

export function selectReviewCards(
  builder: StateSelectionBuilder,
  cardIds: Iterable<EntityId>,
  includeSiblingCards = true,
  includeCardHistory = true,
): void {
  const ids = [...new Set(cardIds)];
  builder.selectIds('reviewCards', ids);
  const cards = ids.map((id) => rowById(builder, 'reviewCards', id)).filter(isRow);
  const itemIds = cards.map((row) => row.learning_item_id).filter(isString);
  selectLearningItems(builder, itemIds, false, includeSiblingCards);
  if (!includeCardHistory) return;
  builder.selectRelations('reviewAttempts', 'card_id', ids);
  builder.selectRelations('reviewEvents', 'card_id', ids);
  const attempts = selectedRows(builder, 'reviewAttempts');
  const events = selectedRows(builder, 'reviewEvents');
  const attemptIds = [
    ...new Set([
      ...attempts.map((row) => row.id),
      ...events.map((row) => row.review_attempt_id).filter(isString),
    ]),
  ];
  builder.selectRelations('reviewEvents', 'review_attempt_id', attemptIds);
}

function isRow(value: NormalizedStateRow | undefined): value is NormalizedStateRow {
  return value !== undefined;
}

function isString(value: string | null | undefined): value is string {
  return typeof value === 'string';
}
