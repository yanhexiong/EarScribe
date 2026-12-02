import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DerivedNotReadyError,
  DerivedRegistry,
  calculateDerivedProgress,
  type DerivedDefinition,
} from './derived-registry.js';
import { createCurrentSchema } from './schema.js';
import type { NormalizedStateRow } from './state-codec.js';

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function database(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  createCurrentSchema(db);
  db.exec(`
    CREATE TABLE fixture_sources(id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE fixture_projection(id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE fixture_history(id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE fixture_statistics(id TEXT PRIMARY KEY,value TEXT NOT NULL);
  `);
  return db;
}

function transaction<Result>(db: DatabaseSync, operation: () => Result): Result {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function definition(
  name: string,
  version: string,
  outputTable: 'fixture_projection' | 'fixture_history' | 'fixture_statistics',
  after: readonly string[] = [],
): DerivedDefinition {
  return {
    name,
    version,
    dependencies: ['fixtureItems'],
    after,
    clear(db) {
      db.exec(`DELETE FROM ${outputTable}`);
    },
    apply(db, changes) {
      const remove = db.prepare(`DELETE FROM ${outputTable} WHERE id=?`);
      const upsert = db.prepare(
        `INSERT INTO ${outputTable}(id,value) SELECT id,value FROM fixture_sources WHERE id=? ON CONFLICT(id) DO UPDATE SET value=excluded.value`,
      );
      for (const change of changes) {
        const previous = change.previous;
        const current = change.current;
        if (previous?.entity === 'fixtureItems') remove.run(previous.id);
        if (current?.entity === 'fixtureItems') upsert.run(current.id);
      }
    },
    rebuildBatch(db, cursor, limit) {
      const rows = db
        .prepare('SELECT id,value FROM fixture_sources WHERE ? IS NULL OR id>? ORDER BY id LIMIT ?')
        .all(cursor, cursor, limit);
      const upsert = db.prepare(
        `INSERT INTO ${outputTable}(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value`,
      );
      let last = cursor;
      for (const row of rows) {
        if (!isStringPair(row)) throw new Error('invalid fixture row');
        upsert.run(row.id, row.value);
        last = row.id;
      }
      const total = readCount(db.prepare('SELECT count(*) AS count FROM fixture_sources').get());
      const next =
        last === null
          ? undefined
          : db.prepare('SELECT 1 FROM fixture_sources WHERE id>? LIMIT 1').get(last);
      return {
        cursor: last,
        processed: rows.length,
        total,
        done: rows.length === 0 || next === undefined,
      };
    },
  };
}

describe('derived data registry', () => {
  it('uses the registered state for stale and ready progress bounds', () => {
    expect(
      calculateDerivedProgress([
        { state: 'stale', progressPercent: 80, processed: 8, total: 10 },
        { state: 'ready', progressPercent: 0, processed: 10, total: 10 },
      ]),
    ).toEqual({ progressPercent: 50, processed: 18, total: 20 });
  });

  it('marks new or changed versions stale without scanning source data', () => {
    const db = database();
    db.prepare("INSERT INTO fixture_sources VALUES('one','value')").run();
    let rebuildCalls = 0;
    const source = definition('target_evidence', 'v2', 'fixture_projection');
    const registry = new DerivedRegistry([
      {
        ...source,
        rebuildBatch: (...args) => {
          rebuildCalls += 1;
          return source.rebuildBatch(...args);
        },
      },
    ]);

    transaction(db, () => registry.initialize(db));

    expect(rebuildCalls).toBe(0);
    expect(registry.status(db)).toMatchObject([
      { name: 'target_evidence', version: 'v2', state: 'stale', processed: 0, total: 0 },
    ]);
    expect(() => registry.requireReady(db, ['target_evidence'])).toThrow(DerivedNotReadyError);
    try {
      registry.requireReady(db, ['target_evidence']);
    } catch (error) {
      expect(error).toMatchObject({
        code: 'derived_rebuilding',
        details: { name: 'target_evidence', progressPercent: 0, processed: 0, total: 0 },
        message: '正在整理历史记录（0%）',
      });
    }

    db.prepare(
      "UPDATE derived_meta SET version='v1',state='ready',processed=1,total=1 WHERE name='target_evidence'",
    ).run();
    transaction(db, () => registry.initialize(db));
    expect(registry.status(db)[0]).toMatchObject({ version: 'v2', state: 'stale' });
  });

  it('orders dependent projections and persists resumable batch cursors', () => {
    const db = database();
    db.prepare("INSERT INTO fixture_sources VALUES('a','A'),('b','B'),('c','C')").run();
    const projections = [
      definition('history', 'history-v1', 'fixture_history', ['target_evidence']),
      definition('target_evidence', 'target-v1', 'fixture_projection'),
    ];
    const registry = new DerivedRegistry(projections);
    transaction(db, () => registry.initialize(db));

    const first = transaction(db, () => registry.runBatch(db, 2));
    expect(first).toMatchObject({
      name: 'target_evidence',
      state: 'rebuilding',
      cursor: 'b',
      processed: 2,
      total: 3,
    });
    expect(registry.status(db)).toMatchObject([
      { name: 'target_evidence', state: 'rebuilding' },
      { name: 'history', state: 'stale' },
    ]);
    expect(() => registry.requireReady(db, ['history'])).toThrow('正在整理历史记录（33%）');

    while (registry.status(db).some((meta) => meta.state !== 'ready'))
      expect(transaction(db, () => registry.runBatch(db, 2))).not.toBeNull();

    expect(registry.status(db)).toMatchObject([
      { name: 'target_evidence', state: 'ready', processed: 3, total: 3 },
      { name: 'history', state: 'ready', processed: 3, total: 3 },
    ]);
    expect(db.prepare('SELECT id,value FROM fixture_history ORDER BY id').all()).toEqual([
      { id: 'a', value: 'A' },
      { id: 'b', value: 'B' },
      { id: 'c', value: 'C' },
    ]);
    registry.requireReady(db, ['history', 'target_evidence']);

    db.prepare("UPDATE derived_meta SET version='old' WHERE name='target_evidence'").run();
    transaction(db, () => registry.initialize(db));
    expect(registry.status(db).map(({ name, state }) => [name, state])).toEqual([
      ['target_evidence', 'stale'],
      ['history', 'stale'],
    ]);
  });

  it('keeps concurrent inserts and deletes correct while a projection resumes', () => {
    const db = database();
    db.prepare(
      "INSERT INTO fixture_sources VALUES('a','A'),('b','B'),('c','C'),('d','D'),('e','E')",
    ).run();
    const target = definition('target_evidence', 'target-v1', 'fixture_projection');
    const registry = new DerivedRegistry([target]);
    transaction(db, () => registry.initialize(db));
    const first = transaction(db, () => registry.runBatch(db, 2));
    expect(first).toMatchObject({ state: 'rebuilding', cursor: 'b' });

    transaction(db, () => {
      db.prepare("INSERT INTO fixture_sources VALUES('0','zero'),('z','Z')").run();
      db.prepare("DELETE FROM fixture_sources WHERE id='a'").run();
      registry.apply(db, [
        { previous: null, current: stateRow('fixtureItems', '0') },
        { previous: null, current: stateRow('fixtureItems', 'z') },
        { previous: stateRow('fixtureItems', 'a'), current: null },
      ]);
    });

    expect(db.prepare("SELECT id,value FROM fixture_projection WHERE id='0'").all()).toEqual([
      { id: '0', value: 'zero' },
    ]);

    let result = first;
    while (result && !result.done) result = transaction(db, () => registry.runBatch(db, 2));

    expect(db.prepare('SELECT id,value FROM fixture_projection ORDER BY id').all()).toEqual(
      db.prepare('SELECT id,value FROM fixture_sources ORDER BY id').all(),
    );
    expect(registry.status(db)[0]).toMatchObject({ state: 'ready', processed: 6, total: 6 });
  });

  it('skips stale incremental hooks and rebuilds the latest source contents', () => {
    const db = database();
    db.prepare("INSERT INTO fixture_sources VALUES('a','A')").run();
    let applyCount = 0;
    const projection = definition('target_evidence', 'target-v1', 'fixture_projection');
    const registry = new DerivedRegistry([
      {
        ...projection,
        apply(source, changes) {
          applyCount += 1;
          projection.apply(source, changes);
        },
      },
    ]);
    transaction(db, () => registry.initialize(db));

    transaction(db, () => {
      db.prepare("INSERT INTO fixture_sources VALUES('b','B')").run();
      registry.apply(db, [{ previous: null, current: stateRow('fixtureItems', 'b') }]);
    });

    expect(applyCount).toBe(0);
    expect(db.prepare('SELECT * FROM fixture_projection').all()).toEqual([]);

    while (registry.status(db).some((meta) => meta.state !== 'ready'))
      expect(transaction(db, () => registry.runBatch(db, 1))).not.toBeNull();

    expect(db.prepare('SELECT id,value FROM fixture_projection ORDER BY id').all()).toEqual(
      db.prepare('SELECT id,value FROM fixture_sources ORDER BY id').all(),
    );
    expect(applyCount).toBe(0);
  });

  it('shares the average progress and keeps it monotone when rebuild sources grow', () => {
    const db = database();
    db.prepare(
      "INSERT INTO fixture_sources VALUES('a','A'),('b','B'),('c','C'),('d','D'),('e','E')",
    ).run();
    const definitions = [
      definition('target_evidence', 'target-v1', 'fixture_projection'),
      definition('history', 'history-v1', 'fixture_history', ['target_evidence']),
      definition('statistics', 'statistics-v1', 'fixture_statistics', ['target_evidence']),
    ];
    const registry = new DerivedRegistry(definitions);
    transaction(db, () => registry.initialize(db));

    const first = transaction(db, () => registry.runBatch(db, 2));
    expect(first).toMatchObject({ name: 'target_evidence', state: 'rebuilding', processed: 2 });
    expect(registry.progress(db).progressPercent).toBe(13);
    try {
      registry.requireReady(db, ['history']);
      throw new Error('expected history reads to remain pending');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'derived_rebuilding',
        details: { progressPercent: registry.progress(db).progressPercent },
      });
    }

    const insertedRows = Array.from({ length: 100 }, (_, index) => {
      const id = `z${String(index).padStart(3, '0')}`;
      return { id, value: id.toUpperCase() };
    });
    transaction(db, () => {
      const insert = db.prepare('INSERT INTO fixture_sources VALUES(?,?)');
      for (const item of insertedRows) insert.run(item.id, item.value);
      registry.apply(
        db,
        insertedRows.map((item) => ({
          previous: null,
          current: stateRow('fixtureItems', item.id),
        })),
      );
    });

    const resumed = new DerivedRegistry(definitions);
    transaction(db, () => resumed.initialize(db));
    expect(resumed.status(db)[0]).toMatchObject({ cursor: 'b', progressPercent: 40 });
    const next = transaction(db, () => resumed.runBatch(db, 2));
    expect(next).toMatchObject({ cursor: 'd', state: 'rebuilding', processed: 4, total: 105 });
    expect(resumed.progress(db).progressPercent).toBe(13);

    while (resumed.status(db).some((meta) => meta.state !== 'ready'))
      expect(transaction(db, () => resumed.runBatch(db, 2))).not.toBeNull();

    for (const table of ['fixture_projection', 'fixture_history', 'fixture_statistics'])
      expect(db.prepare(`SELECT id,value FROM ${table} ORDER BY id`).all()).toEqual(
        db.prepare('SELECT id,value FROM fixture_sources ORDER BY id').all(),
      );
    expect(resumed.progress(db)).toEqual({ progressPercent: 100, processed: 315, total: 315 });
  });

  it('resumes a pre-registry-format rebuilding cursor', () => {
    const db = database();
    db.prepare("INSERT INTO fixture_sources VALUES('a','A'),('b','B'),('c','C')").run();
    const projection = definition('target_evidence', 'target-v1', 'fixture_projection');
    const registry = new DerivedRegistry([projection]);
    transaction(db, () => registry.initialize(db));
    transaction(db, () => registry.runBatch(db, 1));
    transaction(db, () => {
      db.prepare(
        "UPDATE derived_meta SET cursor='a',processed=1,total=3 WHERE name='target_evidence'",
      ).run();
    });

    const resumed = new DerivedRegistry([projection]);
    transaction(db, () => resumed.initialize(db));
    expect(resumed.status(db)[0]).toMatchObject({ cursor: 'a', processed: 1, total: 3 });
    expect(transaction(db, () => resumed.runBatch(db, 1))).toMatchObject({
      cursor: 'b',
      state: 'rebuilding',
      processed: 2,
      total: 3,
    });
  });
});

function stateRow(entity: string, id: string): NormalizedStateRow {
  return {
    entity,
    id,
    position: 0,
    material_id: null,
    revision_id: null,
    exercise_id: null,
    exercise_version_id: null,
    segment_id: null,
    session_id: null,
    attempt_id: null,
    learning_item_id: null,
    observation_id: null,
    review_attempt_id: null,
    card_id: null,
    learner_id: null,
    shelf_id: null,
    parent_id: null,
    ordinal: null,
    json: '{}',
  };
}

function isStringPair(value: unknown): value is { id: string; value: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'value' in value &&
    typeof value.value === 'string'
  );
}

function readCount(value: unknown): number {
  if (
    typeof value === 'object' &&
    value !== null &&
    'count' in value &&
    typeof value.count === 'number'
  )
    return value.count;
  throw new Error('invalid fixture count');
}
