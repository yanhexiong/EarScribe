import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createCurrentSchema } from './schema.js';
import { ensureQueryIndexes } from './query-indexes.js';

describe('query indexes', () => {
  it('creates scoped lookup indexes idempotently without changing data or user_version', () => {
    const db = new DatabaseSync(':memory:');
    try {
      createCurrentSchema(db);
      db.prepare("INSERT INTO state_meta(id,json,arrays_json) VALUES(1,'{}','[]')").run();
      db.prepare(
        "INSERT INTO state_rows(entity,id,position,json) VALUES('learningItems','item-1',0,'{}')",
      ).run();
      const versionBefore = db.prepare('PRAGMA user_version').get();

      ensureQueryIndexes(db);
      ensureQueryIndexes(db);

      const versionAfter = db.prepare('PRAGMA user_version').get();
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'state_rows_%'")
        .all()
        .map((row) => row.name);
      expect(indexes).toContain('state_rows_review_due');
      expect(indexes).toContain('state_rows_material_source_item');
      expect(indexes).toContain('state_rows_exercise_version_number');
      expect(versionAfter).toEqual(versionBefore);
      expect(db.prepare('SELECT COUNT(*) AS count FROM state_rows').get()).toMatchObject({
        count: 1,
      });
    } finally {
      db.close();
    }
  });
});

it('seeks the append position without scanning every row of an entity', () => {
  const db = new DatabaseSync(':memory:');
  try {
    createCurrentSchema(db);
    ensureQueryIndexes(db);
    const sql = 'SELECT COALESCE(MAX(position),-1) AS position FROM state_rows WHERE entity=?';
    const insert = db.prepare('INSERT INTO state_rows(entity,id,position,json) VALUES(?,?,?,?)');
    insert.run('attempts', 'first', 9, '{}');
    insert.run('attempts', 'second', 12, '{}');
    insert.run('sessions', 'other', 99, '{}');
    expect(db.prepare(sql).get('attempts')?.position).toBe(12);
    expect(db.prepare(sql).get('blanks')?.position).toBe(-1);
    expect(
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all('attempts')
        .some(
          (row) =>
            typeof row.detail === 'string' &&
            row.detail.includes('COVERING INDEX state_rows_append_position'),
        ),
    ).toBe(true);
    // A descending-position index lets MAX stop after the first matching row.
    const bytecode = db.prepare(`EXPLAIN ${sql}`).all('attempts');
    const aggregateIndex = bytecode.findIndex((row) => row.opcode === 'AggStep');
    expect(aggregateIndex).toBeGreaterThan(-1);
    expect(bytecode[aggregateIndex + 1]?.opcode).toBe('Goto');
  } finally {
    db.close();
  }
});
