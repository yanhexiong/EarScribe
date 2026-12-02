import type { DatabaseSync } from 'node:sqlite';
import {
  isDecodedStateData,
  isEntityPayload,
  isJsonObject,
  isStateData,
  parseJson,
  stringifyJson,
  type JsonObject,
} from './state-json.js';

export type SqlQuery = (sql: string) => ReturnType<DatabaseSync['prepare']>;

export interface NormalizedStateRow {
  entity: string;
  id: string;
  position: number;
  material_id: string | null;
  revision_id: string | null;
  exercise_id: string | null;
  exercise_version_id: string | null;
  segment_id: string | null;
  session_id: string | null;
  attempt_id: string | null;
  learning_item_id: string | null;
  observation_id: string | null;
  review_attempt_id: string | null;
  card_id: string | null;
  learner_id: string | null;
  shelf_id: string | null;
  parent_id: string | null;
  ordinal: number | null;
  json: string;
}

export interface EncodedState {
  metadataJson: string;
  arraysJson: string;
  rows: NormalizedStateRow[];
}

export interface LoadedState<State> {
  state: State;
  metadataJson: string;
  arraysJson: string;
  rows: NormalizedStateRow[];
  rootFound: boolean;
}

interface Relations {
  revisionMaterial: Map<string, string>;
  segmentRevision: Map<string, string>;
  exerciseMaterial: Map<string, string>;
  exerciseLearner: Map<string, string>;
  versionExercise: Map<string, string>;
  versionRevision: Map<string, string>;
  versionMaterial: Map<string, string>;
  versionLearner: Map<string, string>;
  sessionVersion: Map<string, string>;
  sessionLearner: Map<string, string>;
  attemptSession: Map<string, string>;
  attemptVersion: Map<string, string>;
  attemptLearner: Map<string, string>;
  correctionAttempt: Map<string, string>;
  itemVersion: Map<string, string>;
  itemLearner: Map<string, string>;
  observationItem: Map<string, string>;
  observationLearner: Map<string, string>;
  observationAttempt: Map<string, string>;
  analysisObservation: Map<string, string>;
  cardItem: Map<string, string>;
  cardLearner: Map<string, string>;
  reviewAttemptCard: Map<string, string>;
  reviewAttemptLearner: Map<string, string>;
  reviewEventCard: Map<string, string>;
  reviewEventLearner: Map<string, string>;
  attemptCorrectionId: Map<string, string>;
  reviewEventId: Map<string, string>;
}

const libraryArrays = ['shelves', 'entries', 'plans'] as const;
const knownEntityArrays = new Set([
  'learners',
  'materials',
  'materialRevisions',
  'segments',
  'exercises',
  'exerciseVersions',
  'blanks',
  'sessions',
  'sessionDrafts',
  'attempts',
  'attemptCorrections',
  'learningItems',
  'errorObservations',
  'errorAnalyses',
  'reviewCards',
  'reviewAttempts',
  'reviewEvents',
  'idempotencyReceipts',
  'translations',
]);
function rowsAt(state: JsonObject, entity: string): JsonObject[] {
  const value = state[entity];
  return Array.isArray(value) ? value.filter(isJsonObject) : [];
}

function makeRelations(state: JsonObject): Relations {
  const relation: Relations = {
    revisionMaterial: new Map(),
    segmentRevision: new Map(),
    exerciseMaterial: new Map(),
    exerciseLearner: new Map(),
    versionExercise: new Map(),
    versionRevision: new Map(),
    versionMaterial: new Map(),
    versionLearner: new Map(),
    sessionVersion: new Map(),
    sessionLearner: new Map(),
    attemptSession: new Map(),
    attemptVersion: new Map(),
    attemptLearner: new Map(),
    correctionAttempt: new Map(),
    itemVersion: new Map(),
    itemLearner: new Map(),
    observationItem: new Map(),
    observationLearner: new Map(),
    observationAttempt: new Map(),
    analysisObservation: new Map(),
    cardItem: new Map(),
    cardLearner: new Map(),
    reviewAttemptCard: new Map(),
    reviewAttemptLearner: new Map(),
    reviewEventCard: new Map(),
    reviewEventLearner: new Map(),
    attemptCorrectionId: new Map(),
    reviewEventId: new Map(),
  };
  for (const row of rowsAt(state, 'materialRevisions'))
    setRelation(relation.revisionMaterial, row, 'materialId');
  for (const row of rowsAt(state, 'segments'))
    setRelation(relation.segmentRevision, row, 'revisionId');
  for (const row of rowsAt(state, 'exercises')) {
    setRelation(relation.exerciseMaterial, row, 'materialId');
    setRelation(relation.exerciseLearner, row, 'learnerId');
  }
  for (const row of rowsAt(state, 'exerciseVersions')) {
    setRelation(relation.versionExercise, row, 'exerciseId');
    setRelation(relation.versionRevision, row, 'materialRevisionId');
    const id = stringAt(row, 'id');
    const revisionId = stringAt(row, 'materialRevisionId');
    const exerciseId = stringAt(row, 'exerciseId');
    if (!id) continue;
    const materialId =
      (revisionId && relation.revisionMaterial.get(revisionId)) ??
      (exerciseId && relation.exerciseMaterial.get(exerciseId));
    const learnerId = exerciseId ? relation.exerciseLearner.get(exerciseId) : undefined;
    if (materialId) relation.versionMaterial.set(id, materialId);
    if (learnerId) relation.versionLearner.set(id, learnerId);
  }
  for (const row of rowsAt(state, 'sessions')) {
    setRelation(relation.sessionVersion, row, 'exerciseVersionId');
    setRelation(relation.sessionLearner, row, 'learnerId');
  }
  for (const row of rowsAt(state, 'attempts')) {
    setRelation(relation.attemptSession, row, 'sessionId');
    setRelation(relation.attemptVersion, row, 'exerciseVersionId');
    setRelation(relation.attemptLearner, row, 'learnerId');
  }
  for (const row of rowsAt(state, 'attemptCorrections')) {
    setRelation(relation.correctionAttempt, row, 'attemptId');
    setRelation(relation.attemptCorrectionId, row, 'attemptId');
  }
  for (const row of rowsAt(state, 'learningItems')) {
    setRelation(relation.itemVersion, row, 'exerciseVersionId');
    setRelation(relation.itemLearner, row, 'learnerId');
  }
  for (const row of rowsAt(state, 'errorObservations')) {
    setRelation(relation.observationItem, row, 'learningItemId');
    setRelation(relation.observationAttempt, row, 'attemptId');
    setRelation(relation.observationLearner, row, 'learnerId');
  }
  for (const row of rowsAt(state, 'errorAnalyses'))
    setRelation(relation.analysisObservation, row, 'observationId');
  for (const row of rowsAt(state, 'reviewCards')) {
    setRelation(relation.cardItem, row, 'learningItemId');
    setRelation(relation.cardLearner, row, 'learnerId');
  }
  for (const row of rowsAt(state, 'reviewAttempts')) {
    setRelation(relation.reviewAttemptCard, row, 'cardId');
    setRelation(relation.reviewAttemptLearner, row, 'learnerId');
  }
  for (const row of rowsAt(state, 'reviewEvents')) {
    setRelation(relation.reviewEventCard, row, 'cardId');
    setRelation(relation.reviewEventId, row, 'reviewAttemptId');
    const id = stringAt(row, 'id');
    const cardId = stringAt(row, 'cardId');
    const reviewAttemptId = stringAt(row, 'reviewAttemptId');
    const resolvedCard =
      cardId ?? (reviewAttemptId ? relation.reviewAttemptCard.get(reviewAttemptId) : null);
    const learnerId = resolvedCard ? relation.cardLearner.get(resolvedCard) : null;
    if (id && learnerId) relation.reviewEventLearner.set(id, learnerId);
  }
  return relation;
}

function setRelation(target: Map<string, string>, row: JsonObject, valueKey: string): void {
  const id = stringAt(row, 'id');
  const value = stringAt(row, valueKey);
  if (id && value) target.set(id, value);
}

function rowId(entity: string, value: unknown, position: number): string {
  if (entity === 'translations' && isJsonObject(value))
    return `${String(value.revisionId)}\u001f${String(value.segmentId)}`;
  if (isJsonObject(value) && typeof value.id === 'string') return value.id;
  return `position:${position}`;
}

function rowRelations(
  entity: string,
  value: unknown,
  relation: Relations,
): Omit<NormalizedStateRow, 'entity' | 'id' | 'position' | 'json'> {
  const object = isJsonObject(value) ? value : {};
  const context = isJsonObject(object.context) ? object.context : {};
  const id = stringAt(object, 'id') ?? '';
  const segmentId = stringAt(object, 'segmentId') ?? stringAt(context, 'segmentId');
  const revisionId =
    stringAt(object, 'revisionId') ??
    stringAt(object, 'materialRevisionId') ??
    stringAt(context, 'materialRevisionId') ??
    (segmentId ? relation.segmentRevision.get(segmentId) : null);
  const exerciseVersionId =
    stringAt(object, 'exerciseVersionId') ??
    (entity === 'sessionDrafts'
      ? relation.sessionVersion.get(stringAt(object, 'sessionId') ?? '')
      : null) ??
    (entity === 'attemptCorrections'
      ? relation.attemptVersion.get(stringAt(object, 'attemptId') ?? '')
      : null) ??
    (entity === 'errorObservations'
      ? relation.itemVersion.get(stringAt(object, 'learningItemId') ?? '')
      : null) ??
    (entity === 'errorAnalyses'
      ? relation.itemVersion.get(
          relation.observationItem.get(relation.analysisObservation.get(id) ?? '') ?? '',
        )
      : null);
  const exerciseId =
    stringAt(object, 'exerciseId') ??
    (exerciseVersionId ? relation.versionExercise.get(exerciseVersionId) : null);
  const sessionId =
    stringAt(object, 'sessionId') ??
    (entity === 'attemptCorrections'
      ? relation.attemptSession.get(stringAt(object, 'attemptId') ?? '')
      : null);
  const materialId =
    stringAt(object, 'materialId') ??
    (entity === 'library.entries' ? stringAt(object, 'importedMaterialId') : null) ??
    stringAt(context, 'materialId') ??
    (revisionId ? relation.revisionMaterial.get(revisionId) : null) ??
    (exerciseId ? relation.exerciseMaterial.get(exerciseId) : null) ??
    (exerciseVersionId ? relation.versionMaterial.get(exerciseVersionId) : null);
  const learnerId =
    stringAt(object, 'learnerId') ??
    (entity === 'sessionDrafts'
      ? relation.sessionLearner.get(stringAt(object, 'sessionId') ?? '')
      : null) ??
    (entity === 'attemptCorrections'
      ? relation.attemptLearner.get(stringAt(object, 'attemptId') ?? '')
      : null) ??
    (entity === 'errorAnalyses'
      ? relation.observationLearner.get(relation.analysisObservation.get(id) ?? '')
      : null) ??
    (entity === 'reviewEvents' ? relation.reviewEventLearner.get(id) : null) ??
    (entity === 'reviewAttempts' ? relation.reviewAttemptLearner.get(id) : null) ??
    (entity === 'idempotencyReceipts' ? receiptLearner(object, relation) : null) ??
    (exerciseId ? relation.exerciseLearner.get(exerciseId) : null) ??
    (exerciseVersionId ? relation.versionLearner.get(exerciseVersionId) : null);
  const cardId =
    stringAt(object, 'cardId') ??
    (entity === 'reviewEvents'
      ? relation.reviewAttemptCard.get(stringAt(object, 'reviewAttemptId') ?? '')
      : null);
  const attemptId =
    stringAt(object, 'attemptId') ??
    (entity === 'errorObservations' ? stringAt(object, 'attemptId') : null);
  const learningItemId =
    stringAt(object, 'learningItemId') ??
    (entity === 'errorAnalyses'
      ? relation.observationItem.get(relation.analysisObservation.get(id) ?? '')
      : null);
  return {
    material_id: materialId ?? null,
    revision_id: revisionId ?? null,
    exercise_id: exerciseId ?? null,
    exercise_version_id: exerciseVersionId ?? null,
    segment_id: segmentId ?? null,
    session_id: sessionId ?? null,
    attempt_id: attemptId ?? null,
    learning_item_id: learningItemId ?? null,
    observation_id: stringAt(object, 'observationId'),
    review_attempt_id: stringAt(object, 'reviewAttemptId'),
    card_id: cardId ?? null,
    learner_id: learnerId ?? null,
    shelf_id: stringAt(object, 'shelfId'),
    parent_id: stringAt(object, 'parentRevisionId'),
    ordinal:
      typeof object.ordinal === 'number' && Number.isInteger(object.ordinal)
        ? object.ordinal
        : null,
  };
}

function receiptLearner(receipt: JsonObject, relation: Relations): string | null {
  const operation = stringAt(receipt, 'operation');
  const resultType = stringAt(receipt, 'resultType');
  const resultId = stringAt(receipt, 'resultId');
  if (resultType === 'session' && resultId) return relation.sessionLearner.get(resultId) ?? null;
  if (resultType === 'attempt' && resultId) return relation.attemptLearner.get(resultId) ?? null;
  if (resultType === 'correction' && resultId) {
    const attemptId = relation.attemptCorrectionId.get(resultId);
    return attemptId ? (relation.attemptLearner.get(attemptId) ?? null) : null;
  }
  if (resultType === 'reviewAttempt' && resultId)
    return relation.reviewAttemptLearner.get(resultId) ?? null;
  if (resultType === 'reviewEvent' && resultId) {
    const reviewAttemptId = relation.reviewEventId.get(resultId);
    return reviewAttemptId ? (relation.reviewAttemptLearner.get(reviewAttemptId) ?? null) : null;
  }
  if (operation === 'dictation.submit_unit') {
    const request = parseJson(stringAt(receipt, 'canonicalRequest') ?? '{}', '幂等请求');
    if (isJsonObject(request) && typeof request.sessionId === 'string')
      return relation.sessionLearner.get(request.sessionId) ?? null;
  }
  return null;
}

function toNormalizedRow(
  entity: string,
  value: unknown,
  position: number,
  relation: Relations,
): NormalizedStateRow {
  return {
    entity,
    id: rowId(entity, value, position),
    position,
    ...rowRelations(entity, value, relation),
    json: stringifyJson(value, `state.${entity}[${position}]`),
  };
}

export function encodeState<State>(state: State): EncodedState {
  if (!isJsonObject(state)) throw new Error('应用状态必须是 JSON 对象');
  if (!isStateData(state, state)) throw new Error('应用状态格式无效或缺少必要的关联字段');
  const metadata: JsonObject = {};
  const rawRows: Array<{ entity: string; value: unknown; position: number }> = [];
  const stateArrays: string[] = [];
  for (const [key, value] of Object.entries(state)) {
    if (key === 'library' && isJsonObject(value)) {
      const libraryMetadata = { ...value };
      for (const child of libraryArrays) {
        const rows = value[child];
        if (!Array.isArray(rows)) continue;
        stateArrays.push(`library.${child}`);
        rows.forEach((row, position) =>
          rawRows.push({ entity: `library.${child}`, value: row, position }),
        );
        delete libraryMetadata[child];
      }
      metadata[key] = libraryMetadata;
    } else if (Array.isArray(value)) {
      stateArrays.push(key);
      value.forEach((row, position) => rawRows.push({ entity: key, value: row, position }));
    } else {
      metadata[key] = value;
    }
  }
  const relation = makeRelations(state);
  const rows = rawRows.map(({ entity, value, position }) =>
    toNormalizedRow(entity, value, position, relation),
  );
  const unique = new Set<string>();
  for (const row of rows) {
    const key = `${row.entity}\u001f${row.id}`;
    if (unique.has(key)) throw new Error(`应用状态包含重复记录：${row.entity}/${row.id}`);
    unique.add(key);
  }
  return {
    metadataJson: stringifyJson(metadata, '应用状态元数据'),
    arraysJson: stringifyJson(stateArrays, '应用状态数组目录'),
    rows,
  };
}

export function restoreRows(
  metadata: JsonObject,
  arraysJson: string,
  rows: readonly NormalizedStateRow[],
): JsonObject {
  const state = structuredClone(metadata);
  const marker = parseJson(arraysJson, '应用状态数组目录');
  const arrays = new Map<string, unknown[]>();
  if (Array.isArray(marker))
    for (const entity of marker) if (isString(entity)) arrays.set(entity, []);
  for (const row of rows) {
    const values = arrays.get(row.entity) ?? [];
    values.push(parseJson(row.json, `state.${row.entity}/${row.id}`));
    arrays.set(row.entity, values);
  }
  for (const [entity, values] of arrays) {
    if (entity.startsWith('library.')) {
      const child = entity.slice('library.'.length);
      const library = isJsonObject(state.library) ? state.library : {};
      library[child] = values;
      state.library = library;
    } else {
      state[entity] = values;
    }
  }
  return state;
}

function orderedRows(rows: NormalizedStateRow[]): NormalizedStateRow[] {
  return rows.sort(
    (left, right) => left.position - right.position || left.id.localeCompare(right.id),
  );
}

export function restoreFullState<State>(
  metadataJson: string,
  arraysJson: string,
  rows: NormalizedStateRow[],
  template: State,
): State {
  const metadata = parseJson(metadataJson, '应用状态元数据');
  if (!isJsonObject(metadata)) throw new Error('数据库应用状态元数据格式无效');
  const restored = restoreRows(metadata, arraysJson, orderedRows(rows));
  if (!isDecodedStateData(restored, template))
    throw new Error('数据库应用状态格式与当前版本不兼容');
  return restored;
}

interface SnapshotEntity {
  position: number;
  id: string;
  value: unknown;
}

/** Restores a full snapshot from narrow SQL array rows without decoding each payload twice. */
export function restoreFullStateRows<State>(
  metadataJson: string,
  arraysJson: string,
  sourceRows: readonly unknown[][],
  template: State,
): State {
  const metadata = parseJson(metadataJson, '应用状态元数据');
  if (!isJsonObject(metadata)) throw new Error('数据库应用状态元数据格式无效');
  const marker = parseJson(arraysJson, '应用状态数组目录');
  if (!Array.isArray(marker) || !marker.every(isString))
    throw new Error('数据库应用状态数组目录格式无效');
  const entities = new Map<string, SnapshotEntity[]>();
  for (const entity of marker) {
    if (entities.has(entity)) throw new Error(`数据库应用状态数组目录重复：${entity}`);
    entities.set(entity, []);
  }
  for (const row of sourceRows) {
    if (
      row.length === 4 &&
      typeof row[2] === 'number' &&
      (!Number.isSafeInteger(row[2]) || row[2] < 0)
    )
      throw new Error('数据库完整快照实体顺序无效');
    if (
      row.length !== 4 ||
      !isString(row[0]) ||
      !isString(row[1]) ||
      typeof row[2] !== 'number' ||
      !Number.isSafeInteger(row[2]) ||
      row[2] < 0 ||
      !isString(row[3])
    )
      throw new Error('数据库完整快照实体行格式无效');
    const [entity, id, position, json] = row;
    const selected = entities.get(entity);
    if (!selected) throw new Error(`数据库完整快照包含未登记的实体：${entity}`);
    const payload = parseJson(json, `state.${entity}/${id}`);
    if (rowId(entity, payload, position) !== id)
      throw new Error(`数据库完整快照的实体主键不匹配：${entity}/${id}`);
    if (
      (knownEntityArrays.has(entity) || entity.startsWith('library.')) &&
      !isEntityPayload(entity, payload)
    )
      throw new Error(`数据库完整快照的实体格式无效：${entity}/${id}`);
    selected.push({ position, id, value: payload });
  }

  const restored = { ...metadata };
  for (const [entity, rows] of entities) {
    rows.sort((left, right) => left.position - right.position || left.id.localeCompare(right.id));
    const values: unknown[] = [];
    let previousPosition = -1;
    for (const row of rows) {
      if (row.position <= previousPosition)
        throw new Error(`数据库完整快照的实体顺序无效：${entity}`);
      previousPosition = row.position;
      values.push(row.value);
    }
    if (entity.startsWith('library.')) {
      const child = entity.slice('library.'.length);
      const library = isJsonObject(restored.library) ? restored.library : {};
      library[child] = values;
      restored.library = library;
    } else restored[entity] = values;
  }
  if (!isDecodedStateData(restored, template))
    throw new Error('数据库应用状态格式与当前版本不兼容');
  return restored;
}

export function parseStateRow(value: unknown, expectedEntity: string): NormalizedStateRow {
  if (!isJsonObject(value)) throw new Error('数据库实体行格式无效');
  const entity = value.entity;
  const id = value.id;
  const json = value.json;
  const position = value.position;
  if (
    entity !== expectedEntity ||
    !isString(id) ||
    !isString(json) ||
    typeof position !== 'number' ||
    !Number.isInteger(position)
  )
    throw new Error('数据库实体行与索引不匹配');
  const payload = parseJson(json, `state.${entity}/${id}`);
  if (
    (knownEntityArrays.has(entity) || entity.startsWith('library.')) &&
    (!isEntityPayload(entity, payload) || rowId(entity, payload, position) !== id)
  )
    throw new Error(`数据库实体行的主键或关联字段无效：${entity}/${id}`);
  return {
    entity,
    id,
    position,
    json,
    material_id: nullableString(value.material_id),
    revision_id: nullableString(value.revision_id),
    exercise_id: nullableString(value.exercise_id),
    exercise_version_id: nullableString(value.exercise_version_id),
    segment_id: nullableString(value.segment_id),
    session_id: nullableString(value.session_id),
    attempt_id: nullableString(value.attempt_id),
    learning_item_id: nullableString(value.learning_item_id),
    observation_id: nullableString(value.observation_id),
    review_attempt_id: nullableString(value.review_attempt_id),
    card_id: nullableString(value.card_id),
    learner_id: nullableString(value.learner_id),
    shelf_id: nullableString(value.shelf_id),
    parent_id: nullableString(value.parent_id),
    ordinal:
      typeof value.ordinal === 'number' && Number.isInteger(value.ordinal) ? value.ordinal : null,
  };
}

function addIfPresent(target: Set<string>, value: string | null | undefined): void {
  if (value) target.add(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function stringAt(object: JsonObject, key: string): string | null {
  return nullableString(object[key]);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}
