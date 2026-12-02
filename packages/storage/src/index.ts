import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MaterialCatalogReadModel, StateQuery } from '@listening/contracts';
import {
  initializeStorage,
  type StorageInitializationOptions,
  type MigrationReport,
} from './migration.js';
import { StateRepository } from './state-repository.js';
import { RecordStore } from './record-store.js';
import { RecordRepository } from './record-repository.js';
import type {
  RecordDecoderRegistry,
  RecordRepairPlanner,
  RecordWriteValidatorRegistry,
} from './record-types.js';
import { isJsonObject, parseJson } from './state-json.js';
import { readMaterialCatalog } from './material-catalog.js';
import { ensureQueryIndexes } from './query-indexes.js';
import {
  DerivedRegistry,
  type DerivedDefinition,
  type StateRowChange,
} from './derived-registry.js';
import { withBulkStateIndexes } from './bulk-state-write.js';
import { TargetEvidenceRepository } from './target-evidence-repository.js';
import { applyVerifiedRecordRepair } from './record-repair-guard.js';
import { beginImmediateWrite } from './sqlite-write-admission.js';

export { createHistorySchema } from './history-schema.js';
export { DerivedNotReadyError, DerivedRegistry } from './derived-registry.js';
export { calculateDerivedProgress } from './derived-registry.js';
export type {
  DerivedBatchProgress,
  DerivedBatchResult,
  DerivedDefinition,
  DerivedMeta,
  DerivedOverallProgress,
  DerivedState,
  StateRowChange,
} from './derived-registry.js';
export { TargetEvidenceRepository } from './target-evidence-repository.js';
export { createSqliteStatisticsReadModel } from './statistics-read-model.js';
export type { StatisticsReadProjection } from './statistics-read-model.js';
export { readClozeAnswerHistory } from './cloze-history.js';
export type { ClozeAnswerHistoryRecord } from './cloze-history.js';
export * from './study-calendar.js';
export type { TargetEvidenceKey } from './target-evidence-repository.js';

export type { MigrationReport, StorageInitializationOptions } from './migration.js';
export type {
  RecordRepairPlan,
  RecordRepairPlanner,
  RecordWriteValidator,
  RecordWriteValidatorRegistry,
} from './record-types.js';
export type {
  RecordMetadata,
  RecordDecodeContext,
  RecordDecoder,
  RecordDecoderRegistry,
  RecordPayloadMetadata,
  RecordPayloadKind,
  RecordPayloadMetadataRow,
} from './record-types.js';
export type {
  RecordMetadataOptions,
  RecordCandidateOptions,
  RecordPayloadWrite,
} from './record-repository.js';

export interface SqliteStoreOptions extends StorageInitializationOptions {
  initializeFreshDerived?: boolean;
  recordDecoders?: RecordDecoderRegistry;
  recordWriteValidators?: RecordWriteValidatorRegistry;
  repairRecords?: RecordRepairPlanner;
  derivedDefinitions?: readonly DerivedDefinition[];
}

export interface StorageSnapshot<State> {
  // This is the stable logical learning-backup format, not SQLite's user_version.
  schemaVersion: 1;
  state: State;
  records: { collection: string; id: string; json: string }[];
}

const excludedBackupCollections = [
  'backups',
  'restores',
  'jobs',
  'maintenance',
  'importAssets',
  'localImports',
  'videoSources',
  'exports',
  'desktopSetupActions',
];

/** SQLite owns transaction boundaries; domain code only receives detached aggregate data. */
export class SqliteStore<State> extends RecordStore {
  readonly db: DatabaseSync;
  readonly migration: MigrationReport | null;
  private readonly statements = new Map<string, StatementSync>();
  private readonly state: StateRepository<State>;
  protected readonly records: RecordRepository;
  private inTransaction = false;
  private readonly busyTimeoutStatement: StatementSync;
  private readonly repairRecords: RecordRepairPlanner | undefined;
  readonly targetEvidence: TargetEvidenceRepository;
  readonly derivedRegistry: DerivedRegistry;

  constructor(filename: string, initial: () => State, options: SqliteStoreOptions = {}) {
    super();
    this.repairRecords = options.repairRecords;
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
      this.busyTimeoutStatement = this.prepare('PRAGMA busy_timeout');
      const template = initial();
      const definitions = options.derivedDefinitions ?? [];
      this.derivedRegistry = new DerivedRegistry(definitions);
      this.migration = initializeStorage(
        this.db,
        filename,
        template,
        (sql) => this.prepare(sql),
        options,
        options.initializeFreshDerived
          ? () => {
              this.derivedRegistry.initialize(this.db);
              for (const _definition of definitions) this.derivedRegistry.runBatch(this.db, 1);
            }
          : undefined,
      );
      this.db.exec('PRAGMA journal_mode=WAL;');
      this.transaction(() => ensureQueryIndexes(this.db));
      this.state = new StateRepository(template, (sql) => this.prepare(sql));
      this.records = new RecordRepository(
        this.db,
        (sql) => this.prepare(sql),
        (operation) => this.transaction(operation),
        options.recordDecoders,
        options.recordWriteValidators,
      );
      this.targetEvidence = new TargetEvidenceRepository(this.db);
      this.transaction(() => this.derivedRegistry.initialize(this.db));
    } catch (error) {
      this.statements.clear();
      this.db.close();
      throw error;
    }
  }

  read(scope: StateQuery): State {
    if (!scope) throw new Error('读取必须声明聚合作用域；完整归档请使用 readFullSnapshot');
    return this.withTransaction(() => this.state.load(scope).state, 'DEFERRED');
  }

  /** Full state is reserved for archives and validation, never interactive queries. */
  readFullSnapshot(): State {
    return this.withTransaction(() => this.state.loadFullSnapshot(), 'DEFERRED');
  }

  readStateVersion(): number {
    const row = this.prepare(
      "SELECT json_extract(json,'$.stateVersion') AS version FROM state_meta WHERE id=1",
    ).get();
    if (
      !isJsonObject(row) ||
      typeof row.version !== 'number' ||
      !Number.isSafeInteger(row.version) ||
      row.version < 0
    )
      throw new Error('数据库状态版本无效');
    return row.version;
  }

  readMaterialCatalog(): MaterialCatalogReadModel {
    return this.withTransaction(() => readMaterialCatalog((sql) => this.prepare(sql)), 'DEFERRED');
  }

  run<Result>(operation: (state: State) => Result, scope: StateQuery): Result {
    return this.runProjected(operation, scope, (result) => result);
  }

  /** Mutation, source persistence, derived evidence and response projection share one transaction. */
  runProjected<Mutation, Result>(
    operation: (state: State) => Mutation,
    scope: StateQuery,
    project: (mutation: Mutation) => Result,
  ): Result {
    if (!scope) throw new Error('写入必须声明聚合作用域；完整恢复请使用 runFullSnapshot');
    return this.transaction(() => {
      const loaded = this.state.load(scope);
      const result = synchronous(operation(loaded.state));
      const changes = this.state.save(loaded, loaded.state, scope);
      this.applyDerivedChanges(changes);
      return structuredClone(synchronous(project(result)));
    });
  }

  /** Fixture/restore boundary; production commands must declare an aggregate query. */
  runFullSnapshot<Result>(operation: (state: State) => Result): Result {
    return this.transaction(() => {
      const loaded = this.state.load();
      const result = synchronous(operation(loaded.state));
      this.state.save(loaded, loaded.state);
      this.derivedRegistry.invalidateAll(this.db);
      return structuredClone(result);
    });
  }

  readTransaction<Result>(operation: () => Result): Result {
    return this.withTransaction(operation, 'DEFERRED');
  }

  transaction<Result>(operation: () => Result): Result {
    return this.withTransaction(operation, 'IMMEDIATE');
  }

  private withTransaction<Result>(operation: () => Result, mode: 'DEFERRED' | 'IMMEDIATE'): Result {
    if (this.inTransaction) return synchronous(operation());
    if (mode === 'IMMEDIATE') {
      beginImmediateWrite(this.db, () => {
        const timeout = this.busyTimeoutStatement.get()?.timeout;
        if (typeof timeout !== 'number') throw new Error('无法读取SQLite busy_timeout');
        return timeout;
      });
    } else {
      this.db.exec(`BEGIN ${mode}`);
    }
    this.inTransaction = true;
    try {
      const result = synchronous(operation());
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  exportData(): StorageSnapshot<State> {
    return this.withTransaction(() => {
      const rows = this.prepare(
        `SELECT collection,id,json FROM records WHERE collection NOT IN (${excludedBackupCollections.map(() => '?').join(',')}) ORDER BY rowid`,
      ).all(...excludedBackupCollections);
      const records = rows.map((value) => {
        if (
          !isJsonObject(value) ||
          typeof value.collection !== 'string' ||
          typeof value.id !== 'string' ||
          typeof value.json !== 'string'
        )
          throw new Error('备份记录格式无效');
        return { collection: value.collection, id: value.id, json: value.json };
      });
      return { schemaVersion: 1, state: this.state.loadFullSnapshot(), records };
    }, 'DEFERRED');
  }

  replaceData(snapshot: StorageSnapshot<State>): void {
    if (snapshot.schemaVersion !== 1) throw new Error('不支持的学习备份版本');
    this.transaction(() => {
      withBulkStateIndexes(this.db, () => this.state.replace(snapshot.state));
      this.prepare('DELETE FROM records').run();
      this.records.restoreMany(
        snapshot.records.map((row) => ({
          collection: row.collection,
          id: row.id,
          value: parseJson(row.json, '恢复记录'),
        })),
      );
      applyVerifiedRecordRepair(this.db, this.repairRecords?.(this.db));
      this.records.validateStoredRecords();
      this.derivedRegistry.invalidateAll(this.db);
    });
  }

  close(): void {
    this.statements.clear();
    this.db.close();
  }

  private applyDerivedChanges(changes: readonly StateRowChange[]): void {
    this.derivedRegistry.apply(this.db, changes);
  }

  private prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
}

function synchronous<Result>(result: Result): Result {
  if (result instanceof Promise)
    throw new Error('UnitOfWork和SQLite事务回调必须同步；请在事务外执行IO');
  return result;
}
