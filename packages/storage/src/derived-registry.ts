import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { NormalizedStateRow } from './state-codec.js';

export type DerivedState = 'ready' | 'rebuilding' | 'stale';

export type StateRowChange =
  | { previous: NormalizedStateRow; current: NormalizedStateRow | null }
  | { previous: null; current: NormalizedStateRow };

export interface DerivedBatchProgress {
  cursor: string | null;
  /** Number of source rows handled in this batch. */
  processed: number;
  /** Current number of source rows in this rebuild. */
  total: number;
  done: boolean;
}

export interface DerivedDefinition {
  name: string;
  version: string;
  dependencies: readonly string[];
  after?: readonly string[];
  clear(db: DatabaseSync): void;
  apply(db: DatabaseSync, changes: readonly StateRowChange[]): void;
  rebuildBatch(db: DatabaseSync, cursor: string | null, limit: number): DerivedBatchProgress;
}

export interface DerivedMeta {
  name: string;
  version: string;
  state: DerivedState;
  cursor: string | null;
  processed: number;
  total: number;
  updatedAt: string;
  progressPercent: number;
}

export interface DerivedBatchResult extends DerivedMeta {
  done: boolean;
}

export interface DerivedOverallProgress {
  progressPercent: number;
  processed: number;
  total: number;
}

export class DerivedNotReadyError extends Error {
  readonly code = 'derived_rebuilding';
  readonly details: {
    name: string;
    progressPercent: number;
    processed: number;
    total: number;
  };

  constructor(meta: DerivedMeta) {
    super('正在整理历史记录（' + meta.progressPercent + '%）');
    this.name = 'DerivedNotReadyError';
    this.details = {
      name: meta.name,
      progressPercent: meta.progressPercent,
      processed: meta.processed,
      total: meta.total,
    };
  }
}

interface RegistryStatements {
  selectAll: StatementSync;
  insert: StatementSync;
  update: StatementSync;
  invalidateAll: StatementSync;
}

const statementsByDatabase = new WeakMap<DatabaseSync, RegistryStatements>();
const progressCursorPrefix = 'derived-registry-v1:';

interface ProgressCursorEnvelope {
  cursor: string;
  progressPercent: number;
}

/** Coordinates disposable projections. Each batch commits with its cursor. */
export class DerivedRegistry {
  private readonly definitions: readonly DerivedDefinition[];
  private readonly definitionsByName: ReadonlyMap<string, DerivedDefinition>;

  constructor(definitions: readonly DerivedDefinition[]) {
    this.definitions = orderDefinitions(definitions);
    this.definitionsByName = new Map(this.definitions.map((item) => [item.name, item]));
  }

  /** Startup only compares versions and records stale state; it never scans source rows. */
  initialize(db: DatabaseSync): void {
    requireTransaction(db);
    const statements = statementsFor(db);
    const metadata = new Map(
      readMetaRows(statements.selectAll.all()).map((row) => [row.name, row]),
    );
    for (const definition of this.definitions) {
      const current = metadata.get(definition.name);
      if (!current) {
        const stale = emptyMeta(definition.name, definition.version);
        statements.insert.run(definition.name, definition.version, stale.updatedAt);
        metadata.set(definition.name, stale);
      } else if (current.version !== definition.version) {
        const stale = emptyMeta(definition.name, definition.version);
        writeMeta(statements, stale);
        metadata.set(definition.name, stale);
      }
    }

    // A pending prerequisite invalidates every downstream projection.
    let changed = true;
    while (changed) {
      changed = false;
      for (const definition of this.definitions) {
        if (!definition.after?.length) continue;
        const current = metadata.get(definition.name);
        if (!current || current.state === 'stale') continue;
        if (definition.after.some((name) => metadata.get(name)?.state !== 'ready')) {
          const stale = emptyMeta(definition.name, definition.version);
          writeMeta(statements, stale);
          metadata.set(definition.name, stale);
          changed = true;
        }
      }
    }
  }

  /** Incremental hooks run with source rows in the same caller-owned write transaction. */
  apply(db: DatabaseSync, changes: readonly StateRowChange[]): void {
    requireTransaction(db);
    if (changes.length === 0) return;
    if (this.definitions.length === 0) {
      this.invalidateAll(db);
      return;
    }
    const changedEntities = new Set<string>();
    for (const change of changes) {
      if (change.previous) changedEntities.add(change.previous.entity);
      if (change.current) changedEntities.add(change.current.entity);
    }
    const statements = statementsFor(db);
    const metadata = new Map(
      readMetaRows(statements.selectAll.all()).map((row) => [row.name, row]),
    );
    for (const definition of this.definitions) {
      if (!definition.dependencies.some((entity) => changedEntities.has(entity))) continue;
      const current = metadata.get(definition.name);
      if (!current) throw new Error('派生数据注册记录缺失：' + definition.name);
      if (current.version !== definition.version)
        throw new Error('派生数据版本冲突，请重启服务后继续写入：' + definition.name);
      if (current.state === 'stale') continue;
      definition.apply(db, changes);
    }
  }

  /** Backup restore replaces all sources, so every registered projection must restart. */
  invalidateAll(db: DatabaseSync): void {
    requireTransaction(db);
    statementsFor(db).invalidateAll.run(now());
  }

  status(db: DatabaseSync): DerivedMeta[] {
    const metadata = new Map(
      readMetaRows(statementsFor(db).selectAll.all()).map((row) => [row.name, row]),
    );
    return this.definitions.map((definition) => {
      const row = metadata.get(definition.name);
      if (!row) throw new Error('派生数据注册记录缺失：' + definition.name);
      return row;
    });
  }

  /** One progress value shared by API readiness and worker task reporting. */
  progress(db: DatabaseSync): DerivedOverallProgress {
    return calculateDerivedProgress(this.status(db));
  }

  requireReady(db: DatabaseSync, names: readonly string[]): void {
    const statuses = this.status(db);
    const states = new Map(statuses.map((meta) => [meta.name, meta]));
    const overallProgress = calculateDerivedProgress(statuses);
    for (const name of names) {
      const meta = states.get(name);
      if (!meta) throw new Error('派生数据没有注册：' + name);
      if (meta.state !== 'ready') throw new DerivedNotReadyError({ ...meta, ...overallProgress });
    }
  }

  /** Processes a single bounded batch. The caller commits after this method returns. */
  runBatch(db: DatabaseSync, limit: number): DerivedBatchResult | null {
    requireTransaction(db);
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('派生数据批次数量无效');
    if (this.definitions.length === 0) return null;
    const statements = statementsFor(db);
    const metadata = new Map(
      readMetaRows(statements.selectAll.all()).map((row) => [row.name, row]),
    );

    for (const definition of this.definitions) {
      const current = metadata.get(definition.name);
      if (!current) throw new Error('派生数据注册记录缺失：' + definition.name);
      if (current.version !== definition.version)
        throw new Error('派生数据版本尚未初始化：' + definition.name);
      if (current.state === 'ready') continue;
      if (definition.after?.some((dependency) => metadata.get(dependency)?.state !== 'ready'))
        continue;

      let cursor = current.cursor;
      let processedBefore = current.processed;
      if (current.state === 'stale') {
        definition.clear(db);
        cursor = null;
        processedBefore = 0;
        statements.update.run(definition.version, 'rebuilding', null, 0, 0, now(), definition.name);
      }

      const batch = definition.rebuildBatch(db, cursor, limit);
      validateBatch(batch, cursor, limit);
      const processed = batch.done ? batch.total : processedBefore + batch.processed;
      const state: DerivedState = batch.done ? 'ready' : 'rebuilding';
      const updatedAt = now();
      const calculatedProgress = progressPercent(processed, batch.total, batch.done);
      const monotoneProgress = Math.max(current.progressPercent, calculatedProgress);
      statements.update.run(
        definition.version,
        state,
        batch.done ? null : encodeProgressCursor(batch.cursor!, monotoneProgress),
        processed,
        batch.total,
        updatedAt,
        definition.name,
      );
      return {
        name: definition.name,
        version: definition.version,
        state,
        cursor: batch.done ? null : batch.cursor,
        processed,
        total: batch.total,
        updatedAt,
        progressPercent: state === 'ready' ? 100 : monotoneProgress,
        done: batch.done,
      };
    }

    const pending = this.definitions.find(
      (definition) => metadata.get(definition.name)?.state !== 'ready',
    );
    if (pending) throw new Error('派生数据依赖无法推进：' + pending.name);
    return null;
  }

  definition(name: string): DerivedDefinition | undefined {
    return this.definitionsByName.get(name);
  }
}

function orderDefinitions(definitions: readonly DerivedDefinition[]): DerivedDefinition[] {
  const byName = new Map<string, DerivedDefinition>();
  for (const definition of definitions) {
    if (!definition.name.trim() || !definition.version.trim())
      throw new Error('派生数据名称或版本无效');
    if (byName.has(definition.name)) throw new Error('派生数据名称重复：' + definition.name);
    byName.set(definition.name, definition);
  }

  const ordered: DerivedDefinition[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (name: string) => {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Error('派生数据存在循环依赖：' + name);
    const definition = byName.get(name);
    if (!definition) throw new Error('派生数据依赖未注册：' + name);
    visiting.add(name);
    for (const dependency of definition.after ?? []) visit(dependency);
    visiting.delete(name);
    visited.add(name);
    ordered.push(definition);
  };
  for (const definition of definitions) visit(definition.name);
  return ordered;
}

function validateBatch(
  batch: DerivedBatchProgress,
  previousCursor: string | null,
  limit: number,
): void {
  if (
    (batch.cursor !== null && typeof batch.cursor !== 'string') ||
    !Number.isSafeInteger(batch.processed) ||
    batch.processed < 0 ||
    batch.processed > limit ||
    !Number.isSafeInteger(batch.total) ||
    batch.total < 0 ||
    typeof batch.done !== 'boolean'
  )
    throw new Error('派生数据重建进度无效');
  if (
    !batch.done &&
    (batch.cursor === null || batch.cursor === previousCursor || batch.processed === 0)
  )
    throw new Error('派生数据重建游标没有推进');
}

function statementsFor(db: DatabaseSync): RegistryStatements {
  let statements = statementsByDatabase.get(db);
  if (!statements) {
    statements = {
      selectAll: db.prepare(
        'SELECT name,version,state,cursor,processed,total,updated_at FROM derived_meta ORDER BY name',
      ),
      insert: db.prepare(
        "INSERT INTO derived_meta(name,version,state,cursor,processed,total,updated_at) VALUES(?,?,'stale',NULL,0,0,?)",
      ),
      update: db.prepare(
        'UPDATE derived_meta SET version=?,state=?,cursor=?,processed=?,total=?,updated_at=? WHERE name=?',
      ),
      invalidateAll: db.prepare(
        "UPDATE derived_meta SET state='stale',cursor=NULL,processed=0,total=0,updated_at=?",
      ),
    };
    statementsByDatabase.set(db, statements);
  }
  return statements;
}

function readMetaRows(values: unknown[]): DerivedMeta[] {
  return values.map(readMeta);
}

function readMeta(value: unknown): DerivedMeta {
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    typeof value.version !== 'string' ||
    (value.state !== 'ready' && value.state !== 'rebuilding' && value.state !== 'stale') ||
    (value.cursor !== null && typeof value.cursor !== 'string') ||
    typeof value.processed !== 'number' ||
    !Number.isSafeInteger(value.processed) ||
    value.processed < 0 ||
    typeof value.total !== 'number' ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0 ||
    typeof value.updated_at !== 'string'
  )
    throw new Error('派生数据注册表行格式无效');
  const cursor = decodeProgressCursor(value.cursor);
  return {
    name: value.name,
    version: value.version,
    state: value.state,
    cursor: cursor?.cursor ?? value.cursor,
    processed: value.processed,
    total: value.total,
    updatedAt: value.updated_at,
    progressPercent: Math.max(
      progressPercent(value.processed, value.total, value.state === 'ready'),
      cursor?.progressPercent ?? 0,
    ),
  };
}

function writeMeta(statements: RegistryStatements, metadata: DerivedMeta): void {
  statements.update.run(
    metadata.version,
    metadata.state,
    metadata.state === 'rebuilding' && metadata.cursor !== null
      ? encodeProgressCursor(metadata.cursor, metadata.progressPercent)
      : metadata.cursor,
    metadata.processed,
    metadata.total,
    metadata.updatedAt,
    metadata.name,
  );
}

function progressPercent(processed: number, total: number, done: boolean): number {
  if (done) return 100;
  if (total === 0) return 0;
  return Math.max(0, Math.min(99, Math.floor((processed / total) * 100)));
}

export function calculateDerivedProgress(
  statuses: ReadonlyArray<Pick<DerivedMeta, 'state' | 'progressPercent' | 'processed' | 'total'>>,
): DerivedOverallProgress {
  if (statuses.length === 0) return { progressPercent: 100, processed: 0, total: 0 };
  return {
    progressPercent: Math.floor(
      statuses.reduce((sum, status) => sum + projectionProgressPercent(status), 0) /
        statuses.length,
    ),
    processed: statuses.reduce((sum, status) => sum + status.processed, 0),
    total: statuses.reduce((sum, status) => sum + status.total, 0),
  };
}

function projectionProgressPercent(status: Pick<DerivedMeta, 'state' | 'progressPercent'>): number {
  if (status.state === 'stale') return 0;
  if (status.state === 'ready') return 100;
  return Math.min(99, Math.max(0, status.progressPercent));
}

function encodeProgressCursor(cursor: string, progress: number): string {
  const envelope: ProgressCursorEnvelope = {
    cursor,
    progressPercent: Math.min(99, Math.max(0, Math.floor(progress))),
  };
  return progressCursorPrefix + JSON.stringify(envelope);
}

function decodeProgressCursor(cursor: string | null): ProgressCursorEnvelope | null {
  if (!cursor || !cursor.startsWith(progressCursorPrefix)) return null;
  let value: unknown;
  try {
    value = JSON.parse(cursor.slice(progressCursorPrefix.length));
  } catch (error) {
    throw new Error('派生数据进度游标格式无效', { cause: error });
  }
  if (
    !isRecord(value) ||
    typeof value.cursor !== 'string' ||
    typeof value.progressPercent !== 'number' ||
    !Number.isSafeInteger(value.progressPercent) ||
    value.progressPercent < 0 ||
    value.progressPercent > 99
  )
    throw new Error('派生数据进度游标格式无效');
  return { cursor: value.cursor, progressPercent: value.progressPercent };
}

function emptyMeta(name: string, version: string): DerivedMeta {
  return {
    name,
    version,
    state: 'stale',
    cursor: null,
    processed: 0,
    total: 0,
    updatedAt: now(),
    progressPercent: 0,
  };
}

function now(): string {
  return new Date().toISOString();
}

function requireTransaction(db: DatabaseSync): void {
  if (!db.isTransaction) throw new Error('派生数据必须在SQLite事务中维护');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
