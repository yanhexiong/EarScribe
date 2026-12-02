import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createCurrentSchema } from './schema.js';
import { removeSnapshotCache } from './remove-snapshot-cache.js';

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0).reverse()) db.close();
});

function database(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  createCurrentSchema(db);
  db.exec(`
    INSERT INTO state_meta(id,json,arrays_json) VALUES(1,'{"stateVersion":0}','["materials"]');
    INSERT INTO state_rows(entity,id,position,json)
      VALUES('materials','material-1',0,'{"id":"material-1","title":"preserve"}');
    CREATE TABLE state_snapshot_blocks (
      entity TEXT NOT NULL,bucket INTEGER NOT NULL,payloads_json TEXT NOT NULL,
      ids_json TEXT NOT NULL,positions_json TEXT NOT NULL,row_count INTEGER NOT NULL,
      PRIMARY KEY(entity,bucket)
    ) WITHOUT ROWID;
    CREATE TABLE state_snapshot_dirty_blocks (
      entity TEXT NOT NULL,bucket INTEGER NOT NULL,PRIMARY KEY(entity,bucket)
    ) WITHOUT ROWID;
    CREATE TABLE state_snapshot_meta (
      id INTEGER PRIMARY KEY,block_size INTEGER NOT NULL,format_version INTEGER NOT NULL
    );
    CREATE INDEX state_rows_entity_position_id ON state_rows(entity,position,id);
    CREATE TRIGGER state_snapshot_rows_insert AFTER INSERT ON state_rows BEGIN
      INSERT INTO state_snapshot_dirty_blocks(entity,bucket) VALUES(NEW.entity,0);
    END;
    CREATE TRIGGER state_snapshot_rows_update AFTER UPDATE OF entity,id,position,json ON state_rows BEGIN
      INSERT INTO state_snapshot_dirty_blocks(entity,bucket) VALUES(NEW.entity,0);
    END;
    CREATE TRIGGER state_snapshot_rows_delete AFTER DELETE ON state_rows BEGIN
      INSERT INTO state_snapshot_dirty_blocks(entity,bucket) VALUES(OLD.entity,0);
    END;
    INSERT INTO state_snapshot_meta(id,block_size,format_version) VALUES(1,1024,2);
    INSERT INTO state_snapshot_blocks VALUES('materials',0,'[]','[]','[]',1);
    INSERT INTO state_snapshot_dirty_blocks VALUES('materials',0);
    PRAGMA user_version=2;
  `);
  return db;
}

function exists(db: DatabaseSync, type: string, name: string): boolean {
  return (
    db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get(type, name) !== undefined
  );
}

function expectCacheRemoved(db: DatabaseSync): void {
  for (const trigger of [
    'state_snapshot_rows_insert',
    'state_snapshot_rows_update',
    'state_snapshot_rows_delete',
  ])
    expect(exists(db, 'trigger', trigger)).toBe(false);
  for (const table of [
    'state_snapshot_blocks',
    'state_snapshot_dirty_blocks',
    'state_snapshot_meta',
  ])
    expect(exists(db, 'table', table)).toBe(false);
  expect(exists(db, 'index', 'state_rows_entity_position_id')).toBe(false);
}

describe('remove retired snapshot cache', () => {
  it('drops derived objects without changing source rows, metadata, or schema version', () => {
    const db = database();
    const sourceRows = db.prepare('SELECT * FROM state_rows').all();
    const metadata = db.prepare('SELECT * FROM state_meta').all();

    db.exec('BEGIN IMMEDIATE');
    removeSnapshotCache(db);
    db.exec('COMMIT');

    expect(db.prepare('SELECT * FROM state_rows').all()).toEqual(sourceRows);
    expect(db.prepare('SELECT * FROM state_meta').all()).toEqual(metadata);
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(2);
    expectCacheRemoved(db);
  });

  it('rolls back cleanup so the source rows and derived schema remain intact', () => {
    const db = database();
    const sourceRows = db.prepare('SELECT * FROM state_rows').all();

    db.exec('BEGIN IMMEDIATE');
    removeSnapshotCache(db);
    db.exec('ROLLBACK');

    expect(db.prepare('SELECT * FROM state_rows').all()).toEqual(sourceRows);
    expect(exists(db, 'table', 'state_snapshot_blocks')).toBe(true);
    expect(exists(db, 'trigger', 'state_snapshot_rows_update')).toBe(true);
    expect(exists(db, 'index', 'state_rows_entity_position_id')).toBe(true);
  });

  it('requires the caller transaction and leaves the old schema untouched', () => {
    const db = database();

    expect(() => removeSnapshotCache(db)).toThrow('清理快照缓存必须在SQLite事务内执行');
    expect(exists(db, 'table', 'state_snapshot_blocks')).toBe(true);
  });

  it('is safe to rerun after cache objects have already been dropped', () => {
    const db = database();

    db.exec('BEGIN IMMEDIATE');
    removeSnapshotCache(db);
    removeSnapshotCache(db);
    db.exec('COMMIT');

    expectCacheRemoved(db);
  });
});
