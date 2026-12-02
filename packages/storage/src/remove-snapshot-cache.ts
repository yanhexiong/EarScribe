import type { DatabaseSync } from 'node:sqlite';

/** Removes the derived cache tables introduced in schema version 2. */
export function removeSnapshotCache(db: DatabaseSync): void {
  if (!db.isTransaction) throw new Error('清理快照缓存必须在SQLite事务内执行');
  db.exec(`
    DROP TRIGGER IF EXISTS state_snapshot_rows_insert;
    DROP TRIGGER IF EXISTS state_snapshot_rows_update;
    DROP TRIGGER IF EXISTS state_snapshot_rows_delete;
    DROP TABLE IF EXISTS state_snapshot_blocks;
    DROP TABLE IF EXISTS state_snapshot_dirty_blocks;
    DROP TABLE IF EXISTS state_snapshot_meta;
    DROP INDEX IF EXISTS state_rows_entity_position_id;
  `);
}
