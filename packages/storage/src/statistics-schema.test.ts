import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createCurrentSchema, verifyCurrentSchema } from './schema.js';

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe('derived schema metadata', () => {
  it('creates unified projection metadata and removes per-projection lifecycle tables', () => {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    createCurrentSchema(db);
    db.prepare('INSERT INTO state_meta(id,json,arrays_json) VALUES(1,?,?)').run('{}', '[]');
    expect(() => verifyCurrentSchema(db)).not.toThrow();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='derived_meta'").get()).toEqual({
      name: 'derived_meta',
    });
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE name IN ('history_meta','statistics_projection_meta')",
        )
        .all(),
    ).toEqual([]);
    expect(() =>
      db
        .prepare(
          "INSERT INTO derived_meta(name,version,state,processed,total,updated_at) VALUES('x','1','unknown',0,0,'now')",
        )
        .run(),
    ).toThrow();
  });
});
