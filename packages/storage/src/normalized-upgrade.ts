import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  MigrationCounts,
  MigrationReport,
  StorageInitializationOptions,
} from './migration.js';
import { createMigrationBackup } from './migration-backup.js';
import { CURRENT_SCHEMA_VERSION, createCurrentSchema, verifyCurrentSchema } from './schema.js';
import { removeSnapshotCache } from './remove-snapshot-cache.js';
import { canonicalJson, isJsonObject } from './state-json.js';
import { parseStateRow, restoreFullState } from './state-codec.js';
import { applyVerifiedRecordRepair } from './record-repair-guard.js';

/** Normalized schemas own authoritative rows; later versions add derived structures. */
export function upgradeNormalizedStorage<State>(
  db: DatabaseSync,
  filename: string,
  template: State,
  options: StorageInitializationOptions,
): MigrationReport | null {
  const started = performance.now();
  let backupPath: string | undefined;
  const busyTimeout = db.prepare('PRAGMA busy_timeout').get()?.timeout;
  if (typeof busyTimeout !== 'number' || !Number.isSafeInteger(busyTimeout))
    throw new Error('无法读取数据库写锁等待时间');
  db.exec('PRAGMA busy_timeout=300000');
  try {
    db.exec('BEGIN IMMEDIATE');
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === CURRENT_SCHEMA_VERSION) {
      db.exec('COMMIT');
      verifyCurrentSchema(db);
      return null;
    }
    if (version !== 2 && version !== 3 && version !== 4 && version !== 5)
      throw new Error('等待升级写锁后数据库版本已变化，请重启重试');
    const fromVersion = version;
    const backupSource = new DatabaseSync(filename, { readOnly: true });
    try {
      backupPath = createMigrationBackup(backupSource, filename, fromVersion);
    } finally {
      backupSource.close();
    }
    const source = logicalImage(db, template);
    const backup = new DatabaseSync(backupPath, { readOnly: true });
    try {
      assertImage(source, logicalImage(backup, template));
    } finally {
      backup.close();
    }
    options.migrationFault?.('afterBackup');
    if (fromVersion === 2) removeSnapshotCache(db);
    createCurrentSchema(db);
    options.migrationFault?.('afterStateRows');
    options.migrationFault?.('afterRecords');
    const target = logicalImage(db, template);
    assertImage(source, target);
    const nonAlignmentRecordsHash = recordsHashWithoutAlignments(db);
    const recordRepairCount = applyVerifiedRecordRepair(db, options.repairRecords?.(db));
    const migrated = logicalImage(db, template);
    if (
      source.stateHash !== migrated.stateHash ||
      nonAlignmentRecordsHash !== recordsHashWithoutAlignments(db) ||
      canonicalJson(source.counts) !== canonicalJson(migrated.counts)
    )
      throw new Error('记录修复后状态或对齐记录以外的数据发生变化');
    options.migrationFault?.('beforeCommit');
    db.exec(`PRAGMA user_version=${CURRENT_SCHEMA_VERSION}`);
    verifyCurrentSchema(db);
    db.exec('COMMIT');
    return {
      fromVersion,
      toVersion: CURRENT_SCHEMA_VERSION,
      backupPath,
      elapsedMs: performance.now() - started,
      sourceStateHash: source.stateHash,
      migratedStateHash: migrated.stateHash,
      sourceRecordsHash: source.recordsHash,
      migratedRecordsHash: migrated.recordsHash,
      recordRepairCount,
      before: source.counts,
      after: target.counts,
      jobDefaults: {
        inputVersion: 0,
        runAttempt: 0,
        events: 0,
        history: 0,
        checkpoints: 0,
        staleErrorsArchived: 0,
      },
    };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw new Error(
      `数据库升级失败，旧数据已回滚${backupPath ? `，升级前备份位于 ${backupPath}` : ''}：${error instanceof Error ? error.message : '未知错误'}`,
      { cause: error },
    );
  } finally {
    db.exec(`PRAGMA busy_timeout=${busyTimeout}`);
  }
}

function recordsHashWithoutAlignments(db: DatabaseSync): string {
  const records = db
    .prepare(
      "SELECT collection,id,json FROM records WHERE collection<>'alignments' ORDER BY collection,id",
    )
    .all();
  const payloads = db
    .prepare(
      "SELECT collection,record_id,kind,payload_key,json FROM record_payloads WHERE collection<>'alignments' ORDER BY collection,record_id,kind,payload_key",
    )
    .all();
  return digest(canonicalJson({ records, payloads }));
}

function logicalImage<State>(db: DatabaseSync, template: State) {
  const metadata = db.prepare('SELECT json,arrays_json FROM state_meta WHERE id=1').get();
  if (
    !isJsonObject(metadata) ||
    typeof metadata.json !== 'string' ||
    typeof metadata.arrays_json !== 'string'
  )
    throw new Error('升级前应用状态元数据无效');
  const rows = db
    .prepare('SELECT * FROM state_rows ORDER BY entity,position,id')
    .all()
    .map((row) => {
      if (typeof row.entity !== 'string') throw new Error('升级前实体集合无效');
      return parseStateRow(row, row.entity);
    });
  const state = restoreFullState(metadata.json, metadata.arrays_json, rows, template);
  const records = db.prepare('SELECT collection,id,json FROM records ORDER BY collection,id').all();
  const payloads = db
    .prepare(
      'SELECT collection,record_id,kind,payload_key,json FROM record_payloads ORDER BY collection,record_id,kind,payload_key',
    )
    .all();
  const collections: Record<string, number> = {};
  for (const row of records) {
    if (typeof row.collection !== 'string') throw new Error('升级前记录集合无效');
    collections[row.collection] = (collections[row.collection] ?? 0) + 1;
  }
  const stateRows: Record<string, number> = {};
  for (const row of rows) stateRows[row.entity] = (stateRows[row.entity] ?? 0) + 1;
  const counts: MigrationCounts = { stateRows, records: records.length, collections };
  return {
    stateHash: digest(canonicalJson(state)),
    recordsHash: digest(canonicalJson({ records, payloads })),
    counts,
  };
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function assertImage(
  left: ReturnType<typeof logicalImage>,
  right: ReturnType<typeof logicalImage>,
): void {
  if (
    left.stateHash !== right.stateHash ||
    left.recordsHash !== right.recordsHash ||
    canonicalJson(left.counts) !== canonicalJson(right.counts)
  )
    throw new Error('升级前后源数据的内容或数量不一致');
}
