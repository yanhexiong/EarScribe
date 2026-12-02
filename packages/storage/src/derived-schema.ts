import type { DatabaseSync } from 'node:sqlite';

export function createDerivedSchema(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS derived_meta (' +
      'name TEXT PRIMARY KEY, version TEXT NOT NULL, ' +
      "state TEXT NOT NULL CHECK(state IN ('ready','rebuilding','stale')), " +
      'cursor TEXT, processed INTEGER NOT NULL CHECK(processed>=0), ' +
      'total INTEGER NOT NULL CHECK(total>=0), updated_at TEXT NOT NULL)',
  );
}
