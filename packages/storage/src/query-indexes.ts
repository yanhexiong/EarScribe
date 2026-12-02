import type { DatabaseSync } from 'node:sqlite';

const queryIndexes = [
  `CREATE INDEX IF NOT EXISTS state_rows_append_position
    ON state_rows(entity, position DESC)`,
  `CREATE INDEX IF NOT EXISTS state_rows_session_learner_position
    ON state_rows(learner_id, position DESC) WHERE entity='sessions'`,
  `CREATE INDEX IF NOT EXISTS state_rows_session_status_position
    ON state_rows(learner_id, json_extract(json,'$.status'), position DESC)
    WHERE entity='sessions'`,
  `CREATE INDEX IF NOT EXISTS state_rows_attempt_learner_submitted
    ON state_rows(learner_id, json_extract(json,'$.submittedAt'))
    WHERE entity='attempts'`,
  `CREATE INDEX IF NOT EXISTS state_rows_observation_learner_observed
    ON state_rows(learner_id, json_extract(json,'$.observedAt'))
    WHERE entity='errorObservations'`,
  `CREATE INDEX IF NOT EXISTS state_rows_review_due
    ON state_rows(learner_id, json_extract(json,'$.dueAt'), position)
    WHERE entity='reviewCards'`,
  `CREATE INDEX IF NOT EXISTS state_rows_learning_item_context
    ON state_rows(learner_id, json_extract(json,'$.contextKey'))
    WHERE entity='learningItems'`,
  `CREATE INDEX IF NOT EXISTS state_rows_material_source_item
    ON state_rows(learner_id, json_extract(json,'$.source'), json_extract(json,'$.sourceItemId'))
    WHERE entity='materials'`,
  `CREATE INDEX IF NOT EXISTS state_rows_exercise_version_number
    ON state_rows(exercise_id, json_extract(json,'$.versionNumber') DESC, position DESC)
    WHERE entity='exerciseVersions'`,
  `CREATE INDEX IF NOT EXISTS state_rows_analysis_latest
    ON state_rows(observation_id, json_extract(json,'$.version') DESC)
    WHERE entity='errorAnalyses'`,
  `CREATE INDEX IF NOT EXISTS state_rows_review_attempt_card_version
    ON state_rows(card_id, json_extract(json,'$.cardVersion'), position)
    WHERE entity='reviewAttempts'`,
  `CREATE INDEX IF NOT EXISTS state_rows_review_attempt_learner_observed
    ON state_rows(learner_id, json_extract(json,'$.isCorrect'), json_extract(json,'$.observedAt'))
    WHERE entity='reviewAttempts'`,
  `CREATE INDEX IF NOT EXISTS state_rows_library_plan_learner_date
    ON state_rows(learner_id, json_extract(json,'$.date'))
    WHERE entity='library.plans'`,
  `CREATE INDEX IF NOT EXISTS state_rows_library_entry_revision
    ON state_rows(revision_id, exercise_version_id, shelf_id)
    WHERE entity='library.entries'`,
  `CREATE INDEX IF NOT EXISTS state_rows_library_entry_version
    ON state_rows(exercise_version_id, shelf_id)
    WHERE entity='library.entries'`,
  `CREATE INDEX IF NOT EXISTS state_rows_library_imported_material
    ON state_rows(material_id, shelf_id) WHERE entity='library.entries'`,
  `CREATE INDEX IF NOT EXISTS state_rows_receipt_operation_submission
    ON state_rows(json_extract(json,'$.operation'), json_extract(json,'$.submissionId'))
    WHERE entity='idempotencyReceipts'`,
] as const;

/** Adds query-only indexes. This function never changes rows or the schema version. */
export function ensureQueryIndexes(db: DatabaseSync): void {
  for (const sql of queryIndexes) db.exec(sql);
}
