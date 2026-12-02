import type { DatabaseSync } from 'node:sqlite';

interface SecondaryIndex {
  name: string;
  sql: string;
}

/** Drops non-unique state_rows indexes for a bulk replacement inside the caller's transaction. */
export function withBulkStateIndexes<Result>(db: DatabaseSync, operation: () => Result): Result {
  if (!db.isTransaction) throw new Error('批量替换状态必须处于SQLite事务中');

  const indexes = readNonUniqueIndexes(db);
  const dropped: SecondaryIndex[] = [];
  try {
    for (const index of indexes) {
      db.exec(`DROP INDEX ${quoteIdentifier(index.name)}`);
      dropped.push(index);
    }
    return operation();
  } finally {
    for (const index of dropped.reverse()) db.exec(index.sql);
  }
}

function readNonUniqueIndexes(db: DatabaseSync): SecondaryIndex[] {
  const uniqueness = new Map<string, boolean>();
  for (const row of db.prepare('PRAGMA index_list("state_rows")').all()) {
    if (typeof row.name !== 'string' || typeof row.unique !== 'number')
      throw new Error('state_rows索引目录格式无效');
    uniqueness.set(row.name, row.unique !== 0);
  }

  const indexes: SecondaryIndex[] = [];
  for (const row of db
    .prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='state_rows' AND sql IS NOT NULL ORDER BY name",
    )
    .all()) {
    if (typeof row.name !== 'string' || typeof row.sql !== 'string')
      throw new Error('state_rows索引SQL格式无效');
    if (uniqueness.get(row.name) === false) indexes.push({ name: row.name, sql: row.sql });
  }
  return indexes;
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
