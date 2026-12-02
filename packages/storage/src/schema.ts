import type { DatabaseSync } from 'node:sqlite';
import { createHistorySchema } from './history-schema.js';
import { createStatisticsSchema } from './statistics-schema.js';
import { createDerivedSchema } from './derived-schema.js';
import { isJsonRecord } from './record-json.js';

export const CURRENT_SCHEMA_VERSION = 6;

export function createCurrentSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS state_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      json TEXT NOT NULL,
      arrays_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS state_rows (
      entity TEXT NOT NULL,
      id TEXT NOT NULL,
      position INTEGER NOT NULL,
      material_id TEXT,
      revision_id TEXT,
      exercise_id TEXT,
      exercise_version_id TEXT,
      segment_id TEXT,
      session_id TEXT,
      attempt_id TEXT,
      learning_item_id TEXT,
      observation_id TEXT,
      review_attempt_id TEXT,
      card_id TEXT,
      learner_id TEXT,
      shelf_id TEXT,
      parent_id TEXT,
      ordinal INTEGER,
      json TEXT NOT NULL,
      PRIMARY KEY (entity, id)
    );
    CREATE INDEX IF NOT EXISTS state_rows_material
      ON state_rows(entity, material_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_revision
      ON state_rows(entity, revision_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_exercise
      ON state_rows(entity, exercise_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_exercise_version
      ON state_rows(entity, exercise_version_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_segment
      ON state_rows(entity, segment_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_session
      ON state_rows(entity, session_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_attempt
      ON state_rows(entity, attempt_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_learning_item
      ON state_rows(entity, learning_item_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_observation
      ON state_rows(entity, observation_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_card
      ON state_rows(entity, card_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_learner
      ON state_rows(entity, learner_id, position);
    CREATE INDEX IF NOT EXISTS state_rows_shelf
      ON state_rows(entity, shelf_id, position);
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      json TEXT NOT NULL,
      created_at TEXT,
      updated_at TEXT,
      status TEXT,
      next_run_at TEXT,
      lease_until TEXT,
      input_summary_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (collection, id)
    );
    CREATE INDEX IF NOT EXISTS records_collection_created
      ON records(collection, created_at DESC, id);
    CREATE INDEX IF NOT EXISTS records_runnable_jobs
      ON records(collection, status, next_run_at, lease_until, created_at, id);
    CREATE TABLE IF NOT EXISTS record_payloads (
      collection TEXT NOT NULL,
      record_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('checkpoint', 'output', 'history')),
      payload_key TEXT NOT NULL,
      json TEXT NOT NULL,
      byte_length INTEGER NOT NULL,
      summary_json TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (collection, record_id, kind, payload_key),
      FOREIGN KEY (collection, record_id)
        REFERENCES records(collection, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS record_payloads_kind
      ON record_payloads(collection, kind, record_id, payload_key);
    CREATE TABLE IF NOT EXISTS target_evidence (
      blank_id TEXT PRIMARY KEY,
      analyzer_version TEXT NOT NULL,
      signature TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    );
  `);
  createHistorySchema(db);
  createStatisticsSchema(db);
  createDerivedSchema(db);
  db.exec('DROP TABLE IF EXISTS history_meta; DROP TABLE IF EXISTS statistics_projection_meta;');
}

export function ensureRecordColumns(db: DatabaseSync): void {
  const names = tableColumnNames(db, 'records');
  const required: Array<[string, string]> = [
    ['created_at', 'TEXT'],
    ['updated_at', 'TEXT'],
    ['status', 'TEXT'],
    ['next_run_at', 'TEXT'],
    ['lease_until', 'TEXT'],
    ['input_summary_json', "TEXT NOT NULL DEFAULT '{}'"],
  ];
  for (const [name, type] of required)
    if (!names.has(name)) db.exec(`ALTER TABLE records ADD COLUMN ${name} ${type}`);
}

export function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=?").get(name),
  );
}

export function verifyCurrentSchema(db: DatabaseSync): void {
  for (const name of [
    'state_meta',
    'state_rows',
    'records',
    'record_payloads',
    'history_targets',
    'history_successes',
    'statistics_attempt_outcomes',
    'target_evidence',
    'derived_meta',
  ])
    if (!hasTable(db, name)) throw new Error(`数据库缺少必要的数据表：${name}`);
  if (hasTable(db, 'application_state')) throw new Error('数据库迁移未完成，仍包含旧版整块状态表');
  if (hasTable(db, 'history_meta') || hasTable(db, 'statistics_projection_meta'))
    throw new Error('数据库仍包含旧版派生数据状态表');
  const metadata = db.prepare('SELECT json, arrays_json FROM state_meta WHERE id=1').get();
  if (
    !isJsonRecord(metadata) ||
    typeof metadata.json !== 'string' ||
    typeof metadata.arrays_json !== 'string'
  )
    throw new Error('数据库缺少有效的应用状态元数据');
  const recordColumns = tableColumnNames(db, 'records');
  for (const name of [
    'created_at',
    'updated_at',
    'status',
    'next_run_at',
    'lease_until',
    'input_summary_json',
  ])
    if (!recordColumns.has(name)) throw new Error(`数据库缺少任务索引列：${name}`);
}

function tableColumnNames(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((value) => {
        if (!isJsonRecord(value) || typeof value.name !== 'string' || value.name.length === 0)
          throw new Error(`SQLite PRAGMA table_info(${table}) 返回无效列`);
        return value.name;
      }),
  );
}
