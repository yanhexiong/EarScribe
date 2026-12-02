import type { StateScope, StateQuery } from '@listening/contracts';
import { loadQueryState } from './query-scopes.js';
import { isJsonObject, parseJson } from './state-json.js';
import { type LoadedState, type SqlQuery } from './state-codec.js';
import { StateSelectionBuilder } from './state-selection.js';

export function loadStateForScope<State>(
  template: State,
  scope: StateQuery,
  query: SqlQuery,
): LoadedState<State> {
  if (!isAggregateScope(scope)) return loadQueryState(template, scope, query);
  return loadAggregateState(template, scope, query);
}

function isAggregateScope(scope: StateQuery): scope is StateScope {
  return ['material', 'revision', 'session', 'exerciseVersion'].includes(scope.aggregate);
}

function loadAggregateState<State>(
  template: State,
  scope: StateScope,
  query: SqlQuery,
): LoadedState<State> {
  const metaRow = query('SELECT json, arrays_json FROM state_meta WHERE id=1').get();
  if (
    !isJsonObject(metaRow) ||
    typeof metaRow.json !== 'string' ||
    typeof metaRow.arrays_json !== 'string'
  )
    throw new Error('数据库缺少有效的应用状态元数据');
  const builder = new StateSelectionBuilder(metaRow.json, metaRow.arrays_json, query);
  const add = builder.select.bind(builder);
  const byId = builder.selectIds.bind(builder);
  const byRelation = builder.selectRelations.bind(builder);
  const rootEntity = rootEntityFor(scope);
  byId(rootEntity, [scope.id]);
  const root = builder.entityRow(rootEntity, scope.id);
  if (!root) return builder.finish(template, false);
  const rootPayload = parseJson(root.json, `state.${rootEntity}/${root.id}`);
  if (!isJsonObject(rootPayload)) throw new Error('数据库实体记录格式无效');

  const materialIds = new Set<string>();
  const revisionIds = new Set<string>();
  const exerciseIds = new Set<string>();
  const versionIds = new Set<string>();
  const sessionIds = new Set<string>();
  const attemptIds = new Set<string>();
  const segmentIds = new Set<string>();
  const blankIds = new Set<string>();
  addIfPresent(materialIds, root.material_id);
  addIfPresent(revisionIds, root.revision_id);
  addIfPresent(exerciseIds, root.exercise_id);
  addIfPresent(versionIds, root.exercise_version_id);
  addIfPresent(sessionIds, root.session_id);

  if (scope.aggregate === 'material') {
    materialIds.add(scope.id);
    for (const entity of [
      'materialRevisions',
      'segments',
      'exercises',
      'exerciseVersions',
      'blanks',
      'translations',
    ])
      add(
        entity,
        'SELECT * FROM state_rows WHERE entity=? AND material_id=? ORDER BY position',
        entity,
        scope.id,
      );
  } else if (scope.aggregate === 'revision') {
    revisionIds.add(scope.id);
    addIfPresent(revisionIds, root.parent_id);
    byId('materialRevisions', revisionIds);
    byRelation('segments', 'revision_id', revisionIds);
    if (scope.segmentIds?.length) byId('segments', scope.segmentIds);
    byRelation('translations', 'revision_id', revisionIds);
    add(
      'exerciseVersions',
      'SELECT * FROM state_rows WHERE entity=? AND revision_id=? ORDER BY position',
      'exerciseVersions',
      scope.id,
    );
    for (const row of builder.entityRows('exerciseVersions') ?? [])
      addIfPresent(versionIds, row.id);
    byRelation('blanks', 'exercise_version_id', versionIds);
  } else if (scope.aggregate === 'session') {
    addIfPresent(versionIds, root.exercise_version_id);
    add(
      'sessionDrafts',
      'SELECT * FROM state_rows WHERE entity=? AND session_id=?',
      'sessionDrafts',
      scope.id,
    );
    add(
      'attempts',
      'SELECT * FROM state_rows WHERE entity=? AND session_id=? ORDER BY position',
      'attempts',
      scope.id,
    );
    for (const row of builder.entityRows('attempts') ?? []) addIfPresent(attemptIds, row.id);
    byRelation('attemptCorrections', 'attempt_id', attemptIds);
  } else {
    versionIds.add(scope.id);
    addIfPresent(exerciseIds, root.exercise_id);
    addIfPresent(revisionIds, root.revision_id);
    add(
      'sessions',
      'SELECT * FROM state_rows WHERE entity=? AND exercise_version_id=? ORDER BY position',
      'sessions',
      scope.id,
    );
    for (const row of builder.entityRows('sessions') ?? []) addIfPresent(sessionIds, row.id);
    byRelation('sessionDrafts', 'session_id', sessionIds);
    add(
      'attempts',
      'SELECT * FROM state_rows WHERE entity=? AND exercise_version_id=? ORDER BY position',
      'attempts',
      scope.id,
    );
    for (const row of builder.entityRows('attempts') ?? []) addIfPresent(attemptIds, row.id);
    byRelation('attemptCorrections', 'attempt_id', attemptIds);
  }

  byId('materials', materialIds);
  byId('materialRevisions', revisionIds);
  byId('exercises', exerciseIds);
  byId('exerciseVersions', versionIds);
  for (const row of builder.entityRows('exerciseVersions') ?? []) {
    const version = parseJson(row.json, `state.exerciseVersions/${row.id}`);
    if (!isJsonObject(version)) throw new Error('练习版本记录格式无效');
    addIfPresent(exerciseIds, row.exercise_id);
    addIfPresent(revisionIds, row.revision_id);
    if (Array.isArray(version.segmentIds))
      for (const id of version.segmentIds) if (isString(id)) segmentIds.add(id);
    if (Array.isArray(version.blankIds))
      for (const id of version.blankIds) if (isString(id)) blankIds.add(id);
  }
  byId('segments', segmentIds);
  byId('blanks', blankIds);
  if (scope.aggregate === 'revision') byRelation('translations', 'segment_id', segmentIds);
  for (const row of builder.entityRows('segments') ?? []) {
    addIfPresent(revisionIds, row.revision_id);
    addIfPresent(materialIds, row.material_id);
  }
  for (const row of builder.entityRows('blanks') ?? []) {
    addIfPresent(segmentIds, row.segment_id);
    addIfPresent(versionIds, row.exercise_version_id);
  }
  byId('materials', materialIds);
  byId('materialRevisions', revisionIds);
  byId('exercises', exerciseIds);
  byId('exerciseVersions', versionIds);
  byId('segments', segmentIds);
  byId('blanks', blankIds);

  const learnerId = learnerIdForScope(scope, rootPayload, builder);
  if (learnerId) byId('learners', [learnerId]);

  return builder.finish(template);
}

function learnerIdForScope(
  scope: StateScope,
  root: Record<string, unknown>,
  builder: StateSelectionBuilder,
): string | null {
  if (scope.aggregate === 'session' || scope.aggregate === 'material')
    return stringAt(root, 'learnerId');
  if (scope.aggregate === 'revision') {
    const material = builder
      .entityRows('materials')
      ?.find((row) => row.id === stringAt(root, 'materialId'));
    if (!material) return null;
    const payload = parseJson(material.json, '材料记录');
    return isJsonObject(payload) ? stringAt(payload, 'learnerId') : null;
  }
  const exercise = builder
    .entityRows('exercises')
    ?.find((row) => row.id === stringAt(root, 'exerciseId'));
  if (!exercise) return null;
  const payload = parseJson(exercise.json, '练习记录');
  return isJsonObject(payload) ? stringAt(payload, 'learnerId') : null;
}

function rootEntityFor(scope: StateScope): string {
  switch (scope.aggregate) {
    case 'material':
      return 'materials';
    case 'revision':
      return 'materialRevisions';
    case 'session':
      return 'sessions';
    case 'exerciseVersion':
      return 'exerciseVersions';
  }
}

function addIfPresent(target: Set<string>, value: string | null | undefined): void {
  if (value) target.add(value);
}

function stringAt(object: Record<string, unknown>, key: string): string | null {
  const value = object[key];
  return typeof value === 'string' ? value : null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}
