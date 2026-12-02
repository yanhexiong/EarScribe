import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { withBulkStateIndexes } from './bulk-state-write.js';

function createDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE state_rows (
      entity TEXT NOT NULL,
      id TEXT NOT NULL,
      position INTEGER NOT NULL,
      json TEXT NOT NULL,
      PRIMARY KEY(entity,id),
      UNIQUE(entity,position)
    );
    CREATE INDEX "state_rows_custom""quoted" ON state_rows(entity,position);
    CREATE INDEX state_rows_partial ON state_rows(position DESC) WHERE entity='segments';
    CREATE UNIQUE INDEX state_rows_json_unique ON state_rows(entity,json);
  `);
  return db;
}

function nonUniqueIndexSql(db: DatabaseSync): Record<string, string> {
  const unique = new Map<string, boolean>();
  for (const row of db.prepare('PRAGMA index_list("state_rows")').all()) {
    if (typeof row.name !== 'string' || typeof row.unique !== 'number')
      throw new Error('invalid index list');
    unique.set(row.name, row.unique !== 0);
  }
  const indexes: Record<string, string> = {};
  for (const row of db
    .prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='state_rows' AND sql IS NOT NULL",
    )
    .all()) {
    if (typeof row.name !== 'string' || typeof row.sql !== 'string')
      throw new Error('invalid index SQL');
    if (!unique.get(row.name)) indexes[row.name] = row.sql;
  }
  return Object.fromEntries(
    Object.entries(indexes).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function indexNames(db: DatabaseSync): string[] {
  return db
    .prepare('PRAGMA index_list("state_rows")')
    .all()
    .flatMap((row) => (typeof row.name === 'string' ? [row.name] : []));
}

function uniqueIndexNames(db: DatabaseSync): string[] {
  return db
    .prepare('PRAGMA index_list("state_rows")')
    .all()
    .flatMap((row) => (typeof row.name === 'string' && row.unique === 1 ? [row.name] : []));
}

describe('bulk state writes', () => {
  it('restores the original secondary index SQL and preserves unique indexes', () => {
    const db = createDatabase();
    try {
      const originalSql = nonUniqueIndexSql(db);
      const uniqueNames = uniqueIndexNames(db);
      db.exec('BEGIN IMMEDIATE');
      withBulkStateIndexes(db, () => {
        expect(nonUniqueIndexSql(db)).toEqual({});
        expect(indexNames(db)).toEqual(uniqueNames);
        db.prepare('INSERT INTO state_rows VALUES(?,?,?,?)').run('segments', 's1', 0, '{}');
      });
      expect(nonUniqueIndexSql(db)).toEqual(originalSql);
      db.exec('COMMIT');
      expect(db.prepare('SELECT entity,id,position FROM state_rows').all()).toEqual([
        { entity: 'segments', id: 's1', position: 0 },
      ]);
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
    }
  });

  it('lets the caller roll back both the bulk replacement and index DDL', () => {
    const db = createDatabase();
    try {
      db.prepare('INSERT INTO state_rows VALUES(?,?,?,?)').run('segments', 'old', 0, '{}');
      const originalSql = nonUniqueIndexSql(db);
      db.exec('BEGIN IMMEDIATE');
      expect(() =>
        withBulkStateIndexes(db, () => {
          db.prepare('DELETE FROM state_rows').run();
          db.prepare('INSERT INTO state_rows VALUES(?,?,?,?)').run('segments', 'new', 1, '{}');
          throw new Error('replacement failed');
        }),
      ).toThrow('replacement failed');
      db.exec('ROLLBACK');
      expect(db.prepare('SELECT entity,id,position FROM state_rows').all()).toEqual([
        { entity: 'segments', id: 'old', position: 0 },
      ]);
      expect(nonUniqueIndexSql(db)).toEqual(originalSql);
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
    }
  });

  it('requires an existing transaction and does not invoke the operation otherwise', () => {
    const db = createDatabase();
    const operation = () => {
      throw new Error('must not run');
    };
    try {
      expect(() => withBulkStateIndexes(db, operation)).toThrow('必须处于SQLite事务中');
      expect(nonUniqueIndexSql(db)).not.toEqual({});
    } finally {
      db.close();
    }
  });
});
