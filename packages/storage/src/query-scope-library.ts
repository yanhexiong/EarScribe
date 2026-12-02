import { batches } from './batches.js';
import type { StateQuery } from '@listening/contracts';
import type { StateSelectionBuilder } from './state-selection.js';
import {
  rowById,
  rowObject,
  selectExerciseVersions,
  selectLearnerRows,
  selectRevisionMetadata,
  selectReviewCards,
  selectedRows,
} from './query-scope-state.js';

type LibraryQuery = Extract<StateQuery, { aggregate: 'library' }>;

export function loadLibraryQuery(builder: StateSelectionBuilder, query: LibraryQuery): void {
  selectLearnerRows(builder, query.learnerId);
  switch (query.view) {
    case 'shelves':
      selectShelves(builder, query.learnerId);
      selectShelfEntriesAndTargets(builder);
      return;
    case 'shelf':
      selectShelves(builder, query.learnerId, [query.shelfId]);
      selectShelfEntriesAndTargets(builder, [query.materialRevisionId], [query.exerciseVersionId]);
      if (query.materialId) selectImportTarget(builder, query.materialId);
      return;
    case 'materialOptions':
      selectMaterialOptions(builder, query.learnerId);
      return;
    case 'settings':
      if (query.shelfIds !== undefined) selectShelves(builder, query.learnerId, query.shelfIds);
      return;
    case 'today':
    case 'generateToday': {
      const date = todayForLearner(builder, query.learnerId, query.now);
      selectTodayState(builder, query, date);
      return;
    }
    case 'studyTarget':
      selectShelves(builder, query.learnerId, [query.shelfId]);
      selectShelfEntriesAndTargets(
        builder,
        [],
        [],
        [{ shelfId: query.shelfId, entryId: query.entryId }],
      );
      return;
  }
}

function selectShelves(
  builder: StateSelectionBuilder,
  learnerId: string,
  shelfIds?: readonly string[],
): void {
  if (shelfIds !== undefined) {
    if (shelfIds.length === 0) return;
    builder.select(
      'library.shelves',
      `SELECT * FROM state_rows WHERE entity='library.shelves' AND learner_id=? AND id IN (${shelfIds.map(() => '?').join(',')}) ORDER BY position`,
      learnerId,
      ...shelfIds,
    );
    return;
  }
  builder.select(
    'library.shelves',
    "SELECT * FROM state_rows WHERE entity='library.shelves' AND learner_id=? ORDER BY position",
    learnerId,
  );
}

function selectShelfEntriesAndTargets(
  builder: StateSelectionBuilder,
  explicitRevisionIds: readonly (string | undefined)[] = [],
  explicitVersionIds: readonly (string | undefined)[] = [],
  entryIds?: readonly { shelfId: string; entryId: string }[],
): void {
  const shelfIds = selectedRows(builder, 'library.shelves').map((row) => row.id);
  if (entryIds !== undefined) {
    for (const target of entryIds)
      builder.select(
        'library.entries',
        "SELECT * FROM state_rows WHERE entity='library.entries' AND shelf_id=? AND id=?",
        target.shelfId,
        target.entryId,
      );
  } else if (shelfIds.length) {
    builder.selectRelations('library.entries', 'shelf_id', shelfIds);
  }

  const selectedEntries = selectedRows(builder, 'library.entries');
  builder.selectIds('materials', selectedEntries.map((row) => row.material_id).filter(isString));
  const revisionIds = new Set(selectedEntries.map((row) => row.revision_id).filter(isString));
  const versionIds = new Set(
    selectedEntries.map((row) => row.exercise_version_id).filter(isString),
  );
  for (const id of explicitRevisionIds) if (id) revisionIds.add(id);
  for (const id of explicitVersionIds) if (id) versionIds.add(id);

  selectRevisionMetadata(builder, revisionIds);
  selectExerciseVersions(builder, versionIds);
  if (versionIds.size) builder.selectRelations('sessions', 'exercise_version_id', versionIds);
}

function selectImportTarget(builder: StateSelectionBuilder, materialId: string): void {
  builder.selectIds('materials', [materialId]);
  builder.selectRelations('materialRevisions', 'material_id', [materialId]);
  builder.selectRelations('exercises', 'material_id', [materialId]);
  const exerciseIds = selectedRows(builder, 'exercises')
    .filter((row) => row.material_id === materialId)
    .map((row) => row.id);
  builder.selectRelations('exerciseVersions', 'exercise_id', exerciseIds);
}

export function selectCollectionAssignments(
  builder: StateSelectionBuilder,
  materialIds: readonly string[],
): void {
  for (const batch of batches(materialIds, 400)) {
    if (!batch.length) continue;
    builder.select(
      'library.entries',
      `SELECT * FROM state_rows WHERE entity='library.entries' AND material_id IN (${batch.map(() => '?').join(',')}) AND json_extract(json,'$.importedMaterialId') IS NOT NULL AND exercise_version_id IS NULL`,
      ...batch,
    );
  }
  builder.selectIds(
    'library.shelves',
    selectedRows(builder, 'library.entries')
      .map((row) => row.shelf_id)
      .filter(isString),
  );
}

function selectMaterialOptions(builder: StateSelectionBuilder, learnerId: string): void {
  builder.select(
    'materials',
    "SELECT * FROM state_rows WHERE entity='materials' AND learner_id=? AND json_extract(json,'$.archivedAt') IS NULL ORDER BY position",
    learnerId,
  );
  const materialIds = selectedRows(builder, 'materials').map((row) => row.id);
  for (const batch of batches(materialIds, 400)) {
    if (batch.length === 0) continue;
    const placeholders = batch.map(() => '?').join(',');
    builder.select(
      'materialRevisions',
      `SELECT * FROM state_rows WHERE entity='materialRevisions' AND material_id IN (${placeholders}) AND json_extract(json,'$.status')='ready' AND json_extract(json,'$.publishedAt') IS NOT NULL AND json_extract(json,'$.archivedAt') IS NULL ORDER BY position`,
      ...batch,
    );
  }
  const revisionIds = selectedRows(builder, 'materialRevisions').map((row) => row.id);
  for (const batch of batches(revisionIds, 400)) {
    if (batch.length === 0) continue;
    const placeholders = batch.map(() => '?').join(',');
    builder.select(
      'exerciseVersions',
      `SELECT * FROM state_rows WHERE entity='exerciseVersions' AND revision_id IN (${placeholders}) AND json_extract(json,'$.status')='ready' AND json_extract(json,'$.publishedAt') IS NOT NULL ORDER BY position`,
      ...batch,
    );
  }
  const versions = selectedRows(builder, 'exerciseVersions');
  builder.selectIds('exercises', versions.map((row) => row.exercise_id).filter(isString));
}

function selectTodayState(
  builder: StateSelectionBuilder,
  query: Extract<LibraryQuery, { view: 'today' | 'generateToday' }>,
  date: string,
): void {
  builder.select(
    'library.plans',
    "SELECT * FROM state_rows WHERE entity='library.plans' AND learner_id=? AND json_extract(json,'$.date')=? ORDER BY position",
    query.learnerId,
    date,
  );
  const plans = selectedRows(builder, 'library.plans');
  selectPlanTaskState(builder, plans, query.learnerId);
  if (query.view === 'today') return;

  const settings = settingsFromMetadata(builder, query.learnerId);
  selectShelves(
    builder,
    query.learnerId,
    settings.shelfIds.length === 0 ? undefined : settings.shelfIds,
  );
  selectShelfEntriesAndTargets(builder);
  const includeStandalone = settings.shelfIds.length === 0;
  if (includeStandalone && settings.dailyDictationCount !== 0) {
    selectMaterialOptions(builder, query.learnerId);
    const versionIds = selectedRows(builder, 'exerciseVersions').map((row) => row.id);
    selectExerciseVersions(builder, versionIds, true);
  }
  if (!settings.includeReviews || settings.dailyReviewCount === 0) return;

  const dueCardIds = selectDueLibraryCards(
    builder,
    query.learnerId,
    query.now,
    settings.shelfIds,
    includeStandalone,
    settings.prioritizeOverdueErrors,
  );
  selectReviewCards(builder, dueCardIds, false, false);
  if (settings.prioritizeOverdueErrors) {
    const itemIds = dueCardIds
      .map((id) => rowById(builder, 'reviewCards', id)?.learning_item_id ?? null)
      .filter(isString);
    if (itemIds.length) builder.selectRelations('errorObservations', 'learning_item_id', itemIds);
  }
  const dueCardVersions: Array<{ cardId: string; version: number }> = [];
  for (const cardId of dueCardIds) {
    const card = rowById(builder, 'reviewCards', cardId);
    if (!card) continue;
    const value = rowObject(card, '复习卡片').version;
    if (typeof value === 'number' && Number.isInteger(value))
      dueCardVersions.push({ cardId, version: value });
  }
  selectPlanReviewProgress(builder, dueCardVersions);
}

function selectDueLibraryCards(
  builder: StateSelectionBuilder,
  learnerId: string,
  now: string,
  shelfIds: string[],
  includeStandalone: boolean,
  prioritizeOverdueErrors: boolean,
): string[] {
  const scopeFilter = includeStandalone
    ? ''
    : `AND EXISTS (SELECT 1 FROM state_rows unit
        JOIN state_rows shelf ON shelf.entity='library.shelves' AND shelf.id=unit.shelf_id
        WHERE unit.entity='library.entries' AND json_extract(unit.json,'$.kind')='unit'
          AND shelf.learner_id=? AND unit.revision_id=version.revision_id
          AND (unit.exercise_version_id IS NULL OR unit.exercise_version_id=version.id)
          ${shelfIds.length ? `AND shelf.id IN (${shelfIds.map(() => '?').join(',')})` : ''})`;
  const priority = prioritizeOverdueErrors
    ? `CAST(julianday(?) - julianday(json_extract(card.json,'$.dueAt')) AS INTEGER) DESC,
      (SELECT COUNT(*) FROM state_rows observation
       WHERE observation.entity='errorObservations' AND observation.learning_item_id=item.id
         AND observation.learner_id=card.learner_id
         AND json_extract(observation.json,'$.invalidatedAt') IS NULL
         AND json_extract(observation.json,'$.deletedAt') IS NULL) DESC,`
    : '';
  const sql = `SELECT card.* FROM state_rows card
    JOIN state_rows item ON item.entity='learningItems' AND item.id=card.learning_item_id
    JOIN state_rows version ON version.entity='exerciseVersions' AND version.id=item.exercise_version_id
    JOIN state_rows revision ON revision.entity='materialRevisions' AND revision.id=version.revision_id
    JOIN state_rows material ON material.entity='materials' AND material.id=revision.material_id AND material.learner_id=?
    WHERE card.entity='reviewCards' AND card.learner_id=? AND item.learner_id=card.learner_id
      AND json_extract(card.json,'$.archivedAt') IS NULL
      AND json_extract(card.json,'$.status') NOT IN ('suspended','archived')
      AND json_extract(card.json,'$.dueAt')<=?
      AND json_extract(item.json,'$.archivedAt') IS NULL
      AND COALESCE(json_extract(item.json,'$.paused'),0)=0
      AND json_extract(revision.json,'$.status')='ready'
      AND json_extract(revision.json,'$.publishedAt') IS NOT NULL
      AND json_extract(revision.json,'$.archivedAt') IS NULL
      AND json_extract(material.json,'$.archivedAt') IS NULL
      ${scopeFilter}
    ORDER BY ${priority} json_extract(card.json,'$.dueAt'),card.id LIMIT 180`;
  const cards = builder.select(
    'reviewCards',
    sql,
    learnerId,
    learnerId,
    now,
    ...(includeStandalone ? [] : [learnerId, ...shelfIds]),
    ...(prioritizeOverdueErrors ? [now] : []),
  );
  return cards.map((row) => row.id);
}

function selectPlanTaskState(
  builder: StateSelectionBuilder,
  plans: readonly ReturnType<typeof selectedRows>[number][],
  learnerId: string,
): void {
  const versionIds = new Set<string>();
  const reviewCardVersions: Array<{ cardId: string; version: number }> = [];
  const entries: Array<{ shelfId: string; entryId: string }> = [];
  for (const row of plans) {
    const plan = rowObject(row, '每日计划');
    if (!Array.isArray(plan.tasks)) throw new Error('每日计划任务字段无效');
    for (const task of plan.tasks) {
      if (!isRecord(task)) throw new Error('每日计划任务格式无效');
      if (typeof task.shelfId === 'string' && typeof task.entryId === 'string')
        entries.push({ shelfId: task.shelfId, entryId: task.entryId });
      if (typeof task.exerciseVersionId === 'string') versionIds.add(task.exerciseVersionId);
      if (
        typeof task.reviewCardId === 'string' &&
        typeof task.reviewCardVersion === 'number' &&
        Number.isInteger(task.reviewCardVersion)
      )
        reviewCardVersions.push({ cardId: task.reviewCardId, version: task.reviewCardVersion });
    }
  }
  const shelfIds = [...new Set(entries.map((entry) => entry.shelfId))];
  selectShelves(builder, learnerId, shelfIds);
  selectShelfEntriesAndTargets(builder, [], [...versionIds], entries);
  if (reviewCardVersions.length) {
    const cardIds = [...new Set(reviewCardVersions.map((target) => target.cardId))];
    selectReviewCards(builder, cardIds, false, false);
    selectPlanReviewProgress(builder, reviewCardVersions);
  }
}

function selectPlanReviewProgress(
  builder: StateSelectionBuilder,
  cardVersions: readonly { cardId: string; version: number }[],
): void {
  const pairs = [
    ...new Map(
      cardVersions.map((target) => [`${target.cardId}\u001f${target.version}`, target] as const),
    ).values(),
  ];
  for (const batch of batches(pairs, 400)) {
    if (batch.length === 0) continue;
    const values = batch.map(() => '(?,?)').join(',');
    const parameters = batch.flatMap((target) => [target.cardId, target.version]);
    builder.select(
      'reviewEvents',
      `WITH targets(card_id,card_version) AS (VALUES ${values})
        SELECT event.* FROM state_rows event
        JOIN targets ON targets.card_id=event.card_id
        WHERE event.entity='reviewEvents'
          AND json_extract(event.json,'$.priorCardVersion')>=targets.card_version
        ORDER BY event.position`,
      ...parameters,
    );
    builder.select(
      'reviewAttempts',
      `WITH targets(card_id,card_version) AS (VALUES ${values})
        SELECT attempt.* FROM state_rows attempt
        JOIN targets ON targets.card_id=attempt.card_id
        WHERE attempt.entity='reviewAttempts'
          AND json_extract(attempt.json,'$.cardVersion')=targets.card_version
          AND NOT EXISTS (
            SELECT 1 FROM state_rows event
            WHERE event.entity='reviewEvents' AND event.review_attempt_id=attempt.id
          )
        ORDER BY attempt.position`,
      ...parameters,
    );
  }
}

function settingsFromMetadata(
  builder: StateSelectionBuilder,
  learnerId: string,
): {
  shelfIds: string[];
  includeReviews: boolean;
  prioritizeOverdueErrors: boolean;
  dailyDictationCount?: number;
  dailyReviewCount?: number;
} {
  const library = builder.metadata().library;
  if (!isRecord(library)) throw new Error('合集元数据格式无效');
  const settings = isRecord(library.settings) ? library.settings : {};
  const learnerSettings = settings[learnerId];
  if (learnerSettings === undefined)
    return { shelfIds: [], includeReviews: true, prioritizeOverdueErrors: true };
  if (!isRecord(learnerSettings)) throw new Error('学习计划设置格式无效');
  const shelfIds = learnerSettings.shelfIds;
  if (!Array.isArray(shelfIds) || !shelfIds.every((id) => typeof id === 'string'))
    throw new Error('学习计划合集选择格式无效');
  const includeReviews = learnerSettings.includeReviews;
  if (includeReviews !== undefined && typeof includeReviews !== 'boolean')
    throw new Error('学习计划复习设置格式无效');
  return {
    shelfIds,
    includeReviews: includeReviews ?? true,
    prioritizeOverdueErrors: learnerSettings.prioritizeOverdueErrors !== false,
    dailyDictationCount:
      typeof learnerSettings.dailyDictationCount === 'number'
        ? learnerSettings.dailyDictationCount
        : undefined,
    dailyReviewCount:
      typeof learnerSettings.dailyReviewCount === 'number'
        ? learnerSettings.dailyReviewCount
        : undefined,
  };
}

function todayForLearner(builder: StateSelectionBuilder, learnerId: string, now: string): string {
  selectLearnerRows(builder, learnerId);
  const learnerRow = builder.entityRow('learners', learnerId);
  if (!learnerRow) throw new Error(`学习者不存在：${learnerId}`);
  const learner = rowObject(learnerRow, '学习者');
  const timeZone = learner.timeZone;
  if (typeof timeZone !== 'string' || !timeZone) throw new Error(`学习者时区无效：${learnerId}`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(Date.parse(now)));
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  const year = value('year');
  const month = value('month');
  const day = value('day');
  if (!year || !month || !day) throw new Error('无法确定本地日期');
  return `${year}-${month}-${day}`;
}

function isString(value: string | null): value is string {
  return value !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
