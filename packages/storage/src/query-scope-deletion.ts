import { batches } from './batches.js';
import type { StateQuery } from '@listening/contracts';
import type { StateSelectionBuilder } from './state-selection.js';
import { rowObject, selectedRows } from './query-scope-state.js';

type MaterialDeletionQuery = Extract<StateQuery, { aggregate: 'materialDeletion' }>;

export function loadMaterialDeletionQuery(
  builder: StateSelectionBuilder,
  query: MaterialDeletionQuery,
): boolean {
  builder.select(
    'materials',
    "SELECT * FROM state_rows WHERE entity='materials' AND id=? AND learner_id=?",
    query.materialId,
    query.learnerId,
  );
  const material = builder.entityRow('materials', query.materialId);
  if (!material) return false;

  builder.selectRelations('materialRevisions', 'material_id', [query.materialId]);
  builder.selectRelations('exercises', 'material_id', [query.materialId]);
  const revisionIds = selectedRows(builder, 'materialRevisions').map((row) => row.id);
  const exerciseIds = selectedRows(builder, 'exercises').map((row) => row.id);
  builder.selectRelations('exerciseVersions', 'material_id', [query.materialId]);
  if (exerciseIds.length) builder.selectRelations('exerciseVersions', 'exercise_id', exerciseIds);
  const versions = selectedRows(builder, 'exerciseVersions');
  const versionIds = [...new Set(versions.map((row) => row.id))];
  builder.selectRelations('sessions', 'exercise_version_id', versionIds);
  builder.selectRelations('attempts', 'exercise_version_id', versionIds);
  builder.selectRelations('learningItems', 'exercise_version_id', versionIds);
  const itemIds = selectedRows(builder, 'learningItems').map((row) => row.id);
  builder.selectRelations('reviewCards', 'learning_item_id', itemIds);
  builder.selectRelations('errorObservations', 'material_id', [query.materialId]);
  builder.selectRelations('library.entries', 'revision_id', revisionIds);
  builder.selectRelations('library.entries', 'material_id', [query.materialId]);
  builder.selectRelations('library.entries', 'exercise_version_id', versionIds);
  selectPlanReferences(builder, versionIds, query.learnerId);

  const payload = rowObject(material, '材料');
  if (typeof payload.mediaId === 'string')
    builder.select(
      'materials',
      "SELECT * FROM state_rows WHERE entity='materials' AND id<>? AND json_extract(json,'$.mediaId')=? ORDER BY position",
      query.materialId,
      payload.mediaId,
    );
  return true;
}

function selectPlanReferences(
  builder: StateSelectionBuilder,
  versionIds: readonly string[],
  learnerId: string,
): void {
  for (const batch of batches(versionIds, 400)) {
    if (batch.length === 0) continue;
    const placeholders = batch.map(() => '?').join(',');
    builder.select(
      'library.plans',
      `SELECT * FROM state_rows plan
        WHERE plan.entity='library.plans' AND plan.learner_id=?
          AND EXISTS (
            SELECT 1 FROM json_each(plan.json,'$.tasks') task
            WHERE json_extract(task.value,'$.kind')='study'
              AND json_extract(task.value,'$.exerciseVersionId') IN (${placeholders})
          )
        ORDER BY plan.position`,
      learnerId,
      ...batch,
    );
  }
}
