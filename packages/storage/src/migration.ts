import { createHash } from 'node:crypto';
import { createMigrationBackup } from './migration-backup.js';
import { upgradeNormalizedStorage } from './normalized-upgrade.js';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { decodeRecord, encodeRecord } from './record-codec.js';
import { normalizeLegacyJob } from './legacy-job.js';
import type { EncodedRecord, EncodedRecordPayload, RecordPayloadKind } from './record-types.js';
import { canonicalJson, isJsonObject, isStateData, parseJson } from './state-json.js';
import {
  encodeState,
  parseStateRow,
  restoreFullState,
  type NormalizedStateRow,
} from './state-codec.js';
import {
  CURRENT_SCHEMA_VERSION,
  createCurrentSchema,
  ensureRecordColumns,
  hasTable,
  verifyCurrentSchema,
} from './schema.js';
import type { RecordRepairPlanner } from './record-types.js';
import { applyVerifiedRecordRepair } from './record-repair-guard.js';

type Prepare = (sql: string) => StatementSync;

export interface MigrationCounts {
  collections: Record<string, number>;
  records: number;
  stateRows: Record<string, number>;
}

export interface MigrationReport {
  fromVersion: number;
  toVersion: number;
  backupPath: string;
  elapsedMs: number;
  sourceStateHash: string;
  migratedStateHash: string;
  sourceRecordsHash: string;
  migratedRecordsHash: string;
  recordRepairCount?: number;
  before: MigrationCounts;
  after: MigrationCounts;
  jobDefaults: {
    inputVersion: number;
    runAttempt: number;
    events: number;
    history: number;
    checkpoints: number;
    staleErrorsArchived: number;
  };
}

export interface StorageInitializationOptions {
  initialRecords?: readonly { collection: string; id: string; value: unknown }[];
  repairRecords?: RecordRepairPlanner;
  migrationFault?: (
    phase: 'afterBackup' | 'afterStateRows' | 'afterRecords' | 'beforeCommit',
  ) => void;
}

interface LegacyRecord {
  collection: string;
  id: string;
  json: string;
}

interface LegacyImage {
  state: unknown;
  records: LegacyRecord[];
  fingerprint: string;
}

const migrationBusyTimeoutMs = 5 * 60 * 1000;

export function initializeStorage<State>(
  db: DatabaseSync,
  filename: string,
  initial: State,
  prepare: Prepare,
  options: StorageInitializationOptions = {},
  onFresh?: () => void,
): MigrationReport | null {
  const version = readUserVersion(db, prepare);
  if (version > CURRENT_SCHEMA_VERSION) throw new Error('数据库版本高于当前程序，无法安全打开');
  if (version === CURRENT_SCHEMA_VERSION) {
    verifyCurrentSchema(db);
    runCurrentRecordRepair(db, filename, options.repairRecords);
    return null;
  }
  if (version === 2 || version === 3 || version === 4 || version === 5)
    return upgradeNormalizedStorage(db, filename, initial, options);
  if ((version === 0 && hasTable(db, 'application_state')) || version === 1)
    return withMigrationTransaction(db, filename, initial, prepare, options);
  if (version !== 0) throw new Error(`不支持的数据库版本：${version}`);
  initializeFresh(db, initial, prepare, options, onFresh);
  return null;
}

function runCurrentRecordRepair(
  db: DatabaseSync,
  filename: string,
  planner: RecordRepairPlanner | undefined,
): void {
  if (!planner) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    const plan = planner(db);
    if (plan?.changedCount) {
      const source = new DatabaseSync(filename, { readOnly: true });
      try {
        createMigrationBackup(source, filename, CURRENT_SCHEMA_VERSION);
      } finally {
        source.close();
      }
      applyVerifiedRecordRepair(db, plan);
    }
    db.exec('COMMIT');
  } catch (error) {
    rollback(db);
    throw new Error(
      `数据库记录修复失败，原有数据已回滚：${error instanceof Error ? error.message : '未知错误'}`,
      { cause: error },
    );
  }
}

function initializeFresh<State>(
  db: DatabaseSync,
  initial: State,
  prepare: Prepare,
  options: StorageInitializationOptions,
  onFresh?: () => void,
): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = readUserVersion(db, prepare);
    if (version === CURRENT_SCHEMA_VERSION) {
      db.exec('COMMIT');
      verifyCurrentSchema(db);
      return;
    }
    if (version !== 0) throw new Error('数据库初始化时版本已变化，请重启服务');
    createCurrentSchema(db);
    const encoded = encodeState(initial);
    writeStateImage(prepare, encoded);
    for (const { collection, id, value } of options.initialRecords ?? []) {
      writeEncodedRecord(prepare, collection, id, encodeRecord(collection, id, value));
    }
    onFresh?.();
    db.exec(`PRAGMA user_version=${CURRENT_SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    rollback(db);
    throw error;
  }
  verifyCurrentSchema(db);
}

function withMigrationTransaction<State>(
  db: DatabaseSync,
  filename: string,
  initial: State,
  prepare: Prepare,
  options: StorageInitializationOptions,
): MigrationReport | null {
  const priorBusyTimeoutMs = readBusyTimeout(prepare);
  db.exec(`PRAGMA busy_timeout=${migrationBusyTimeoutMs}`);
  try {
    db.exec('BEGIN IMMEDIATE');
    const version = readUserVersion(db, prepare);
    if (version === CURRENT_SCHEMA_VERSION) {
      db.exec('COMMIT');
      verifyCurrentSchema(db);
      return null;
    }
    if (version > CURRENT_SCHEMA_VERSION) throw new Error('数据库版本高于当前程序，无法安全打开');
    if (version !== 1 && !(version === 0 && hasTable(db, 'application_state')))
      throw new Error(`等待数据库写锁后发现无法迁移的数据库版本：${version}`);
    return migrateLegacyV1(db, filename, initial, prepare, version, options);
  } catch (error) {
    rollback(db);
    if (isSqliteBusy(error))
      throw new Error('等待其他进程完成数据库迁移或写入超时；原数据库未更改，请稍后重启', {
        cause: error,
      });
    throw error;
  } finally {
    db.exec(`PRAGMA busy_timeout=${priorBusyTimeoutMs}`);
  }
}

function readBusyTimeout(prepare: Prepare): number {
  const row = prepare('PRAGMA busy_timeout').get();
  if (!isJsonObject(row) || typeof row.timeout !== 'number' || !Number.isSafeInteger(row.timeout))
    throw new Error('无法读取SQLite busy_timeout');
  return row.timeout;
}

function isSqliteBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (isJsonObject(error) && (error.errcode === 5 || error.errcode === 6)) return true;
  return error.message.includes('database is locked') || error.message.includes('database is busy');
}

function migrateLegacyV1<State>(
  db: DatabaseSync,
  filename: string,
  initial: State,
  prepare: Prepare,
  fromVersion: number,
  options: StorageInitializationOptions,
): MigrationReport {
  const started = performance.now();
  let backupPath: string | undefined;
  try {
    const sourceBackup = new DatabaseSync(filename, { readOnly: true });
    let createdBackupPath: string;
    try {
      createdBackupPath = createMigrationBackup(sourceBackup, filename, fromVersion);
    } finally {
      sourceBackup.close();
    }
    backupPath = createdBackupPath;
    options.migrationFault?.('afterBackup');
    const backupImage = readMigrationBackupImage(createdBackupPath, fromVersion);

    const currentVersion = readUserVersion(db, prepare);
    if (currentVersion !== fromVersion)
      throw new Error('数据库版本在迁移写锁内发生变化；已停止以保护原数据');
    const sourceImage = readLegacyImage(db, prepare);
    if (sourceImage.fingerprint !== backupImage.fingerprint)
      throw new Error('迁移前备份与写锁内的旧数据快照不一致');

    const sourceState = sourceImage.state;
    if (!isStateData(sourceState, initial)) throw new Error('旧应用状态格式无效');
    const sourceEncoded = encodeState(sourceState);
    const expectedStateHash = sha256(canonicalJson(sourceState));
    const expectedRecords = normalizeLegacyRecords(sourceImage.records);
    const jobDefaults = countJobDefaults(sourceImage.records, expectedRecords);
    const expectedRecordsHash = hashRecords(expectedRecords);
    const before = countLegacy(sourceEncoded.rows, expectedRecords);

    ensureRecordColumns(db);
    createCurrentSchema(db);
    writeStateImage(prepare, sourceEncoded);
    options.migrationFault?.('afterStateRows');
    for (const record of expectedRecords) {
      const encoded = encodeRecord(record.collection, record.id, record.value);
      writeEncodedRecord(prepare, record.collection, record.id, encoded);
    }
    options.migrationFault?.('afterRecords');

    const targetRows = readStateRows(db, prepare);
    const targetCounts = countStateRows(targetRows);
    if (!sameJson(before.stateRows, targetCounts)) throw new Error('实体行数量校验失败');
    const stateMetadataRow = prepare('SELECT json,arrays_json FROM state_meta WHERE id=1').get();
    if (
      !isJsonObject(stateMetadataRow) ||
      typeof stateMetadataRow.json !== 'string' ||
      typeof stateMetadataRow.arrays_json !== 'string'
    )
      throw new Error('迁移后的状态元数据缺失');
    const migratedState = restoreFullState(
      stateMetadataRow.json,
      stateMetadataRow.arrays_json,
      targetRows,
      initial,
    );
    const migratedStateHash = sha256(canonicalJson(migratedState));
    if (migratedStateHash !== expectedStateHash) throw new Error('迁移后状态内容哈希不一致');

    const targetRecords = readRecordValues(db, prepare);
    if (targetRecords.length !== expectedRecords.length) throw new Error('records数量校验失败');
    const sourceRecordsHash = hashRecords(expectedRecords);
    const migratedBeforeRepairHash = hashRecords(targetRecords);
    if (migratedBeforeRepairHash !== sourceRecordsHash)
      throw new Error('records迁移后内容哈希不一致');
    const recordRepairCount = applyVerifiedRecordRepair(db, options.repairRecords?.(db));
    const migratedRecordsHash = hashRecords(readRecordValues(db, prepare));
    options.migrationFault?.('beforeCommit');

    db.exec('DROP TABLE application_state');
    db.exec(`PRAGMA user_version=${CURRENT_SCHEMA_VERSION}`);
    verifyCurrentSchema(db);
    const after = countLegacy(targetRows, targetRecords);
    const report: MigrationReport = {
      fromVersion,
      toVersion: CURRENT_SCHEMA_VERSION,
      backupPath: createdBackupPath,
      elapsedMs: performance.now() - started,
      sourceStateHash: expectedStateHash,
      migratedStateHash,
      sourceRecordsHash,
      migratedRecordsHash,
      recordRepairCount,
      before,
      after,
      jobDefaults,
    };
    db.exec('COMMIT');
    return report;
  } catch (error) {
    rollback(db);
    const reason = error instanceof Error ? error.message : '未知错误';
    const backupNote = backupPath ? `，迁移前备份位于 ${backupPath}` : '';
    throw new Error(`数据库升级失败，旧数据已回滚${backupNote}：${reason}`, {
      cause: error,
    });
  }
}

function readMigrationBackupImage(path: string, expectedVersion: number): LegacyImage {
  const backup = new DatabaseSync(path, { readOnly: true });
  try {
    const prepare = (sql: string) => backup.prepare(sql);
    const version = readUserVersion(backup, prepare);
    if (version !== expectedVersion) throw new Error('迁移前备份的数据库版本不一致');
    return readLegacyImage(backup, prepare);
  } finally {
    backup.close();
  }
}

function readLegacyImage(db: DatabaseSync, prepare: Prepare): LegacyImage {
  if (!hasTable(db, 'application_state')) throw new Error('旧数据库缺少application_state');
  const stateRow = prepare('SELECT json FROM application_state WHERE id=1').get();
  if (!isJsonObject(stateRow) || typeof stateRow.json !== 'string')
    throw new Error('旧数据库的应用状态行缺失');
  const records = hasTable(db, 'records')
    ? prepare('SELECT collection,id,json FROM records ORDER BY collection,id')
        .all()
        .map(parseLegacyRecord)
    : [];
  const state = parseJson(stateRow.json, '旧应用状态');
  const fingerprint = sha256(
    JSON.stringify([
      stateRow.json,
      records.map((record) => [record.collection, record.id, record.json]),
    ]),
  );
  return { state, records, fingerprint };
}

function parseLegacyRecord(value: unknown): LegacyRecord {
  if (
    !isJsonObject(value) ||
    typeof value.collection !== 'string' ||
    typeof value.id !== 'string' ||
    typeof value.json !== 'string'
  )
    throw new Error('旧records记录格式无效');
  return { collection: value.collection, id: value.id, json: value.json };
}

interface ExpectedRecord {
  collection: string;
  id: string;
  value: unknown;
}

function normalizeLegacyRecords(records: readonly LegacyRecord[]): ExpectedRecord[] {
  return records.map((row) => {
    const value = parseJson(row.json, `旧records.${row.collection}/${row.id}`);
    return {
      collection: row.collection,
      id: row.id,
      value: row.collection === 'jobs' ? normalizeLegacyJob(value) : value,
    };
  });
}

function countJobDefaults(records: readonly LegacyRecord[], normalized: readonly ExpectedRecord[]) {
  let inputVersion = 0;
  let runAttempt = 0;
  let events = 0;
  let history = 0;
  let checkpoints = 0;
  let staleErrorsArchived = 0;
  for (let index = 0; index < records.length; index += 1) {
    const before = records[index]!;
    if (before.collection !== 'jobs') continue;
    const old = parseJson(before.json, `旧任务 ${before.id}`);
    const next = normalized[index]!.value;
    if (!isJsonObject(old) || !isJsonObject(next)) continue;
    if (old.inputVersion === undefined) inputVersion += 1;
    if (old.runAttempt === undefined) runAttempt += 1;
    if (old.events === undefined) events += 1;
    if (old.history === undefined) history += 1;
    if (old.checkpoints === undefined) checkpoints += 1;
    if (
      typeof old.error === 'string' &&
      (old.status === 'succeeded' || old.status === 'needs_review') &&
      next.error === undefined
    )
      staleErrorsArchived += 1;
  }
  return { inputVersion, runAttempt, events, history, checkpoints, staleErrorsArchived };
}

function writeStateImage(prepare: Prepare, encoded: ReturnType<typeof encodeState>): void {
  prepare(
    'INSERT INTO state_meta(id,json,arrays_json) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json,arrays_json=excluded.arrays_json',
  ).run(encoded.metadataJson, encoded.arraysJson);
  for (const row of encoded.rows) insertStateRow(prepare, row);
}

export function insertStateRow(prepare: Prepare, row: NormalizedStateRow): void {
  prepare(
    'INSERT INTO state_rows(entity,id,position,material_id,revision_id,exercise_id,exercise_version_id,segment_id,session_id,attempt_id,learning_item_id,observation_id,review_attempt_id,card_id,learner_id,shelf_id,parent_id,ordinal,json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.entity,
    row.id,
    row.position,
    row.material_id,
    row.revision_id,
    row.exercise_id,
    row.exercise_version_id,
    row.segment_id,
    row.session_id,
    row.attempt_id,
    row.learning_item_id,
    row.observation_id,
    row.review_attempt_id,
    row.card_id,
    row.learner_id,
    row.shelf_id,
    row.parent_id,
    row.ordinal,
    row.json,
  );
}

function writeEncodedRecord(
  prepare: Prepare,
  collection: string,
  id: string,
  encoded: EncodedRecord,
): void {
  const index = encoded.index;
  prepare(
    'INSERT INTO records(collection,id,json,created_at,updated_at,status,next_run_at,lease_until,input_summary_json) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET json=excluded.json,created_at=excluded.created_at,updated_at=excluded.updated_at,status=excluded.status,next_run_at=excluded.next_run_at,lease_until=excluded.lease_until,input_summary_json=excluded.input_summary_json',
  ).run(
    collection,
    id,
    encoded.json,
    index.createdAt,
    index.updatedAt,
    index.status,
    index.nextRunAt,
    index.leaseUntil,
    index.inputSummaryJson ?? '{}',
  );
  prepare('DELETE FROM record_payloads WHERE collection=? AND record_id=?').run(collection, id);
  for (const payload of encoded.payloads) {
    prepare(
      'INSERT INTO record_payloads(collection,record_id,kind,payload_key,json,byte_length,summary_json,position) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      payload.collection,
      payload.recordId,
      payload.kind,
      payload.key,
      payload.json,
      payload.byteLength,
      payload.summaryJson,
      payload.position,
    );
  }
}

function readStateRows(db: DatabaseSync, prepare: Prepare): NormalizedStateRow[] {
  const result: NormalizedStateRow[] = [];
  const entities = prepare('SELECT DISTINCT entity FROM state_rows ORDER BY entity').all();
  for (const value of entities) {
    if (!isJsonObject(value) || typeof value.entity !== 'string')
      throw new Error('迁移后的实体清单无效');
    const entity = value.entity;
    const rows = prepare('SELECT * FROM state_rows WHERE entity=? ORDER BY position').all(entity);
    result.push(...rows.map((row) => parseStateRow(row, entity)));
  }
  return result;
}

function readRecordValues(db: DatabaseSync, prepare: Prepare): ExpectedRecord[] {
  const result: ExpectedRecord[] = [];
  const rows = prepare('SELECT collection,id,json FROM records ORDER BY collection,id').all();
  for (const value of rows) {
    const row = parseLegacyRecord(value);
    const payloadRows = prepare(
      'SELECT kind,payload_key AS key,json FROM record_payloads WHERE collection=? AND record_id=? ORDER BY kind,position',
    ).all(row.collection, row.id);
    const payloads: Array<Pick<EncodedRecordPayload, 'kind' | 'key' | 'json'>> = [];
    for (const payload of payloadRows) {
      if (
        !isJsonObject(payload) ||
        typeof payload.kind !== 'string' ||
        typeof payload.key !== 'string' ||
        typeof payload.json !== 'string'
      )
        throw new Error('迁移后的任务载荷记录无效');
      if (payload.kind !== 'checkpoint' && payload.kind !== 'output' && payload.kind !== 'history')
        throw new Error('迁移后的任务载荷类型无效');
      payloads.push({ kind: payload.kind, key: payload.key, json: payload.json });
    }
    result.push({
      collection: row.collection,
      id: row.id,
      value: decodeRecord(row.collection, row.json, payloads),
    });
  }
  return result;
}

function countLegacy(rows: readonly NormalizedStateRow[], records: readonly ExpectedRecord[]) {
  const stateRows = countStateRows(rows);
  const collections: Record<string, number> = {};
  for (const record of records)
    collections[record.collection] = (collections[record.collection] ?? 0) + 1;
  return { collections, records: records.length, stateRows };
}

function countStateRows(rows: readonly NormalizedStateRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.entity] = (counts[row.entity] ?? 0) + 1;
  return counts;
}

function hashRecords(records: readonly ExpectedRecord[]): string {
  const values = [...records]
    .sort(
      (left, right) =>
        left.collection.localeCompare(right.collection) || left.id.localeCompare(right.id),
    )
    .map((record) => [record.collection, record.id, record.value]);
  return sha256(canonicalJson(values));
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function readUserVersion(db: DatabaseSync, prepare: Prepare): number {
  const row = prepare('PRAGMA user_version').get();
  if (
    !isJsonObject(row) ||
    typeof row.user_version !== 'number' ||
    !Number.isInteger(row.user_version)
  )
    throw new Error('无法读取数据库版本');
  return row.user_version;
}

function rollback(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK');
  } catch {
    // There may be no active transaction after a failed BEGIN or COMMIT.
  }
}
