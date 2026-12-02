import type { DatabaseSync } from 'node:sqlite';
export type { StateRowChange } from './derived-registry.js';

export function createHistorySchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS history_targets (
      blank_id TEXT PRIMARY KEY,
      signature TEXT NOT NULL,
      lexical_key TEXT NOT NULL,
      form_tag TEXT,
      context_key TEXT NOT NULL,
      segment_id TEXT NOT NULL,
      version_id TEXT NOT NULL,
      revision_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS history_targets_segment ON history_targets(segment_id);
    CREATE INDEX IF NOT EXISTS history_targets_version ON history_targets(version_id);
    CREATE INDEX IF NOT EXISTS history_targets_revision ON history_targets(revision_id);
    CREATE TABLE IF NOT EXISTS history_successes (
      source TEXT NOT NULL CHECK(source IN ('dictation','review')),
      source_id TEXT NOT NULL,
      blank_id TEXT NOT NULL,
      learner_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('lexical_item','error_form')),
      key TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      context_key TEXT,
      segment_id TEXT NOT NULL,
      version_id TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      item_id TEXT,
      card_id TEXT,
      PRIMARY KEY(source,source_id,blank_id,kind,key)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS history_successes_group
      ON history_successes(learner_id,kind,key,observed_at);
    CREATE INDEX IF NOT EXISTS history_successes_blank ON history_successes(blank_id);
    CREATE INDEX IF NOT EXISTS history_successes_segment ON history_successes(segment_id);
    CREATE INDEX IF NOT EXISTS history_successes_version ON history_successes(version_id);
    CREATE INDEX IF NOT EXISTS history_successes_revision ON history_successes(revision_id);
    CREATE INDEX IF NOT EXISTS history_successes_item ON history_successes(item_id);
    CREATE INDEX IF NOT EXISTS history_successes_card ON history_successes(card_id);
  `);
}
