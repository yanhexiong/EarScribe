import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createCurrentSchema, ensureRecordColumns, verifyCurrentSchema } from './schema.js';

it('reads and verifies SQLite table_info rows through the PRAGMA decoder', () => {
  const db = new DatabaseSync(':memory:');
  try {
    createCurrentSchema(db);
    db.prepare('INSERT INTO state_meta(id,json,arrays_json) VALUES(1,?,?)').run('{}', '[]');
    ensureRecordColumns(db);
    expect(() => verifyCurrentSchema(db)).not.toThrow();
  } finally {
    db.close();
  }
});
