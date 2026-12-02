import type { DatabaseSync } from 'node:sqlite';

export function createStatisticsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS statistics_attempt_outcomes (
      attempt_id TEXT NOT NULL,
      outcome_position INTEGER NOT NULL,
      learner_id TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      blank_id TEXT NOT NULL,
      is_correct INTEGER NOT NULL CHECK(is_correct IN (0,1)),
      state TEXT NOT NULL CHECK(state IN ('answered','empty','skipped')),
      form_tag TEXT CHECK(form_tag IS NULL OR form_tag IN ('noun_plural_omission','verb_inflection_difference')),
      PRIMARY KEY(attempt_id,outcome_position)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS statistics_attempt_outcomes_learner_date
      ON statistics_attempt_outcomes(learner_id,submitted_at,attempt_id);
    CREATE INDEX IF NOT EXISTS statistics_attempt_outcomes_blank
      ON statistics_attempt_outcomes(blank_id);
  `);
}
