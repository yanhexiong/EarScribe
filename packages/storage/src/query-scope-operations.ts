import { batches } from './batches.js';
import type { StateQuery, StateScope } from '@listening/contracts';
import type { StateSelectionBuilder } from './state-selection.js';
import {
  rowById,
  rowObject,
  selectExerciseVersions,
  selectExerciseVersionMetadata,
  selectLearnerRows,
  selectLearningItems,
  selectObservations,
  selectRevisionMetadata,
  selectReviewCards,
  selectRevisions,
  selectSessions,
  selectedRows,
  stringArrayAt,
} from './query-scope-state.js';
import { loadLearnerHistoryGraph } from './query-scope-history.js';
import { selectCollectionAssignments } from './query-scope-library.js';

export function selectOperationQuery(
  builder: StateSelectionBuilder,
  query: Exclude<
    StateQuery,
    | StateScope
    | { aggregate: 'history' }
    | { aggregate: 'dueReviews' }
    | { aggregate: 'statistics' }
    | { aggregate: 'materialDeletion' }
    | { aggregate: 'library' }
  >,
): boolean {
  switch (query.aggregate) {
    case 'creation':
      selectLearnerRows(builder, query.learnerId);
      return true;
    case 'exercise': {
      selectExerciseVersions(builder, [query.id], query.includeSessions ?? false);
      let version = rowById(builder, 'exerciseVersions', query.id);
      if (!version) {
        builder.select(
          'exerciseVersions',
          "SELECT * FROM state_rows WHERE entity='exerciseVersions' AND exercise_id=? ORDER BY json_extract(json,'$.versionNumber') DESC, position DESC LIMIT 1",
          query.id,
        );
        version = selectedRows(builder, 'exerciseVersions')[0];
        if (version) selectExerciseVersions(builder, [version.id], query.includeSessions ?? false);
      }
      if (query.includeRevisionBody && version?.revision_id)
        selectRevisions(builder, [version.revision_id]);
      if (query.targetRevisionIds?.length) selectRevisions(builder, query.targetRevisionIds);
      if (query.includeCollectionAssignments && version?.material_id)
        selectCollectionAssignments(builder, [version.material_id]);
      return version !== undefined;
    }
    case 'sessionList':
      selectSessionList(builder, query);
      return true;
    case 'revisions':
      selectRevisionList(
        builder,
        query.ids,
        query.metadataOnly ?? false,
        query.includeMaterial ?? false,
      );
      if (query.includeCollectionAssignments)
        selectCollectionAssignments(
          builder,
          selectedRows(builder, 'materials').map((row) => row.id),
        );
      return true;
    case 'sessionSubmission':
      selectReceiptGraph(builder, query.receipt);
      selectSessions(builder, [query.id]);
      if (rowById(builder, 'sessions', query.id)) {
        if (query.includeHistory !== false) loadLearnerHistoryGraph(builder, query.learnerId);
        selectSessionLearningItems(builder, query.id, query.learnerId);
      }
      selectLearnerRows(builder, query.learnerId);
      return rowById(builder, 'sessions', query.id) !== undefined;
    case 'attempt': {
      selectReceiptGraph(builder, query.receipt);
      selectAttemptGraph(builder, query.id);
      selectLearnerRows(builder, query.learnerId);
      return rowById(builder, 'attempts', query.id) !== undefined;
    }
    case 'observation': {
      selectObservations(builder, [query.id]);
      selectLearnerRows(builder, query.learnerId);
      return rowById(builder, 'errorObservations', query.id) !== undefined;
    }
    case 'learningItem': {
      selectLearningItems(builder, [query.id]);
      selectLearnerRows(builder, query.learnerId);
      return rowById(builder, 'learningItems', query.id) !== undefined;
    }
    case 'learningItemByTarget': {
      selectItemByTarget(builder, query.learnerId, query.exerciseVersionId, query.blankId);
      selectLearnerRows(builder, query.learnerId);
      return true;
    }
    case 'learningItems':
      builder.select(
        'learningItems',
        "SELECT * FROM state_rows WHERE entity='learningItems' AND learner_id=? ORDER BY position",
        query.learnerId,
      );
      selectLearnerRows(builder, query.learnerId);
      return true;
    case 'reviewCard': {
      selectReceiptGraph(builder, query.receipt);
      selectReviewCards(builder, [query.id]);
      if (query.includeLearnerHistory) loadLearnerHistoryGraph(builder, query.learnerId);
      selectLearnerRows(builder, query.learnerId);
      return rowById(builder, 'reviewCards', query.id) !== undefined;
    }
    case 'reviewAttempt': {
      selectReceiptGraph(builder, query.receipt);
      builder.selectIds('reviewAttempts', [query.id]);
      const attempt = rowById(builder, 'reviewAttempts', query.id);
      if (attempt?.card_id) selectReviewCards(builder, [attempt.card_id]);
      const result = receiptResult(builder);
      if (result?.type === 'reviewEvent') builder.selectIds('reviewEvents', [result.id]);
      selectLearnerRows(builder, query.learnerId);
      return attempt !== undefined;
    }
    case 'reviewBatch':
      selectReviewCards(builder, query.cardIds, false, false);
      selectLearnerRows(builder, query.learnerId);
      return true;
    default:
      return assertNever(query);
  }
}

function selectSessionList(
  builder: StateSelectionBuilder,
  query: Extract<StateQuery, { aggregate: 'sessionList' }>,
): void {
  const parameters: Array<string | number> = [query.learnerId];
  const conditions = ["entity='sessions'", 'learner_id=?'];
  if (query.statuses?.length) {
    conditions.push(
      `json_extract(json,'$.status') IN (${query.statuses.map(() => '?').join(',')})`,
    );
    parameters.push(...query.statuses);
  }
  if (query.cursor) {
    conditions.push(
      "position < COALESCE((SELECT position FROM state_rows WHERE entity='sessions' AND id=? AND learner_id=?), (SELECT MAX(position)+1 FROM state_rows WHERE entity='sessions' AND learner_id=?))",
    );
    parameters.push(query.cursor, query.learnerId, query.learnerId);
  }
  const limit = query.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500))
    throw new Error('sessions查询limit必须为1到500的整数');
  const tail = limit === undefined ? '' : ' LIMIT ?';
  if (limit !== undefined) parameters.push(limit);
  builder.select(
    'sessions',
    `SELECT * FROM state_rows WHERE ${conditions.join(' AND ')} ORDER BY position DESC${tail}`,
    ...parameters,
  );
  const sessions = selectedRows(builder, 'sessions');
  const versions = sessions.map((row) => row.exercise_version_id).filter(isString);
  selectExerciseVersionMetadata(builder, versions, false, false);
  const versionRows = versions.map((id) => rowById(builder, 'exerciseVersions', id)).filter(isRow);
  builder.selectIds('exercises', versionRows.map((row) => row.exercise_id).filter(isString));
  builder.selectIds('materials', versionRows.map((row) => row.material_id).filter(isString));
  selectLearnerRows(builder, query.learnerId);
}

function selectRevisionList(
  builder: StateSelectionBuilder,
  ids: readonly string[],
  metadataOnly: boolean,
  includeMaterial: boolean,
): void {
  const selectedIds = [...new Set(ids)];
  selectRevisionMetadata(builder, selectedIds);
  const rows = selectedIds.map((id) => rowById(builder, 'materialRevisions', id)).filter(isRow);
  if (includeMaterial) {
    const materialIds = rows.map((row) => row.material_id).filter(isString);
    for (const materialId of materialIds) selectMaterialGraph(builder, materialId);
  }
  if (metadataOnly) return;
  const revisionGraphIds = selectedRows(builder, 'materialRevisions').map((row) => row.id);
  builder.selectRelations('segments', 'revision_id', revisionGraphIds);
  builder.selectRelations('translations', 'revision_id', revisionGraphIds);
  builder.selectRelations('exerciseVersions', 'revision_id', revisionGraphIds);
  const versions = selectedRows(builder, 'exerciseVersions');
  builder.selectRelations(
    'blanks',
    'exercise_version_id',
    versions.map((row) => row.id),
  );
  builder.selectIds('exercises', versions.map((row) => row.exercise_id).filter(isString));
  const segmentIds = new Set(selectedRows(builder, 'segments').map((row) => row.id));
  for (const row of versions) {
    const version = rowObject(row, '练习版本');
    for (const id of stringArrayAt(version, 'segmentIds')) segmentIds.add(id);
  }
  builder.selectIds('segments', segmentIds);
}

function selectAttemptGraph(builder: StateSelectionBuilder, id: string): void {
  builder.selectIds('attempts', [id]);
  const attempt = rowById(builder, 'attempts', id);
  if (!attempt) return;
  if (attempt.session_id) builder.selectIds('sessions', [attempt.session_id]);
  if (attempt.exercise_version_id) selectExerciseVersions(builder, [attempt.exercise_version_id]);
  builder.selectRelations('attemptCorrections', 'attempt_id', [id]);
  builder.selectRelations('errorObservations', 'attempt_id', [id]);
  const observations = selectedRows(builder, 'errorObservations');
  builder.selectRelations(
    'errorAnalyses',
    'observation_id',
    observations.map((row) => row.id),
  );
  selectLearningItems(
    builder,
    observations.map((row) => row.learning_item_id).filter(isString),
    true,
  );
}

function selectItemByTarget(
  builder: StateSelectionBuilder,
  learnerId: string,
  exerciseVersionId: string,
  blankId: string,
): void {
  selectExerciseVersionMetadata(builder, [exerciseVersionId]);
  builder.selectIds('blanks', [blankId]);
  const blank = rowById(builder, 'blanks', blankId);
  const version = rowById(builder, 'exerciseVersions', exerciseVersionId);
  if (!blank || blank.exercise_version_id !== exerciseVersionId || !version?.material_id) return;
  if (blank.segment_id) builder.selectIds('segments', [blank.segment_id]);
  const payload = rowObject(blank, '挖空');
  if (typeof payload.startOffset !== 'number' || typeof payload.endOffset !== 'number')
    throw new Error(`数据库挖空范围无效：${blankId}`);
  const contextKey = `${version.material_id}:${blank.segment_id}:${payload.startOffset}:${payload.endOffset}`;
  builder.select(
    'learningItems',
    "SELECT * FROM state_rows WHERE entity='learningItems' AND learner_id=? AND json_extract(json,'$.contextKey')=?",
    learnerId,
    contextKey,
  );
  const itemIds = selectedRows(builder, 'learningItems').map((row) => row.id);
  selectLearningItems(builder, itemIds);
}

function selectSessionLearningItems(
  builder: StateSelectionBuilder,
  sessionId: string,
  learnerId: string,
): void {
  const session = rowById(builder, 'sessions', sessionId);
  if (!session?.exercise_version_id) return;
  const version = rowById(builder, 'exerciseVersions', session.exercise_version_id);
  if (!version?.material_id) return;
  const versionData = rowObject(version, '练习版本');
  const blankIds = stringArrayAt(versionData, 'blankIds');
  const contextKeys = new Set<string>();
  for (const blankId of blankIds) {
    const blank = rowById(builder, 'blanks', blankId);
    if (!blank?.segment_id) continue;
    const value = rowObject(blank, '挖空');
    if (typeof value.startOffset !== 'number' || typeof value.endOffset !== 'number')
      throw new Error(`数据库挖空范围无效：${blankId}`);
    contextKeys.add(
      `${version.material_id}:${blank.segment_id}:${value.startOffset}:${value.endOffset}`,
    );
  }
  for (const batch of batches([...contextKeys], 400)) {
    if (batch.length === 0) continue;
    const placeholders = batch.map(() => '?').join(',');
    builder.select(
      'learningItems',
      `SELECT * FROM state_rows WHERE entity='learningItems' AND learner_id=? AND json_extract(json,'$.contextKey') IN (${placeholders})`,
      learnerId,
      ...batch,
    );
  }
  selectLearningItems(
    builder,
    selectedRows(builder, 'learningItems').map((row) => row.id),
    true,
  );
}

function selectMaterialGraph(builder: StateSelectionBuilder, materialId: string): void {
  builder.selectIds('materials', [materialId]);
  builder.selectRelations('materialRevisions', 'material_id', [materialId]);
  builder.selectRelations('exercises', 'material_id', [materialId]);
  builder.selectRelations('exerciseVersions', 'material_id', [materialId]);
  builder.selectRelations('segments', 'material_id', [materialId]);
  builder.selectRelations('blanks', 'material_id', [materialId]);
  builder.selectRelations('translations', 'material_id', [materialId]);
}

function selectReceiptGraph(
  builder: StateSelectionBuilder,
  receipt: { operation: string; submissionId: string } | undefined,
): void {
  if (!receipt) return;
  builder.select(
    'idempotencyReceipts',
    "SELECT * FROM state_rows WHERE entity='idempotencyReceipts' AND json_extract(json,'$.operation')=? AND json_extract(json,'$.submissionId')=?",
    receipt.operation,
    receipt.submissionId,
  );
  const result = receiptResult(builder);
  if (!result) return;
  const entity = {
    session: 'sessions',
    attempt: 'attempts',
    correction: 'attemptCorrections',
    reviewAttempt: 'reviewAttempts',
    reviewEvent: 'reviewEvents',
  }[result.type];
  if (entity) builder.selectIds(entity, [result.id]);
}

function receiptResult(builder: StateSelectionBuilder): { type: string; id: string } | undefined {
  const receipt = selectedRows(builder, 'idempotencyReceipts')[0];
  if (!receipt) return undefined;
  const value = rowObject(receipt, '幂等凭据');
  if (typeof value.resultType !== 'string' || typeof value.resultId !== 'string')
    throw new Error(`数据库幂等凭据结果无效：${receipt.id}`);
  return { type: value.resultType, id: value.resultId };
}

function assertNever(value: never): never {
  void value;
  throw new Error('未处理的状态查询');
}

function isRow<T>(value: T | undefined): value is T {
  return value !== undefined;
}

function isString(value: string | null): value is string {
  return value !== null;
}
