import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEmptyState } from '@listening/contracts';
import { SqliteStore } from './index.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const initial = () =>
  createEmptyState({
    id: 'local',
    timeZone: 'Asia/Shanghai',
    createdAt: '2026-10-30T00:00:00.000Z',
  });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'listening-schema2-'));
  directories.push(directory);
  const filename = join(directory, 'listening.sqlite');
  const db = new DatabaseSync(filename);
  db.exec(readFileSync(join(process.cwd(), 'tests/fixtures/schema2-storage.sql'), 'utf8'));
  db.close();
  return filename;
}

function schema3Fixture() {
  const filename = fixture();
  const migrated = new SqliteStore(filename, initial);
  migrated.close();
  const db = new DatabaseSync(filename);
  db.exec('DROP TABLE target_evidence; PRAGMA user_version=3');
  db.close();
  return filename;
}

function schema4Fixture() {
  const filename = fixture();
  const migrated = new SqliteStore(filename, initial);
  migrated.close();
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA user_version=4');
  db.close();
  return filename;
}

function schema5Fixture() {
  const filename = fixture();
  const migrated = new SqliteStore(filename, initial);
  migrated.close();
  const db = new DatabaseSync(filename);
  db.exec(`
    DROP TABLE derived_meta;
    CREATE TABLE history_meta (id INTEGER PRIMARY KEY, needs_rebuild INTEGER NOT NULL);
    INSERT INTO history_meta VALUES(1,0);
    CREATE TABLE statistics_projection_meta (
      id INTEGER PRIMARY KEY, needs_rebuild INTEGER NOT NULL, analyzer_version TEXT NOT NULL
    );
    INSERT INTO statistics_projection_meta VALUES(1,0,'old-v1');
    PRAGMA user_version=5;
  `);
  db.close();
  return filename;
}

function image(filename: string) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    return {
      version: db.prepare('PRAGMA user_version').get()?.user_version,
      schema: db
        .prepare('SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name')
        .all(),
      metadata: db.prepare('SELECT * FROM state_meta').all(),
      state: db.prepare('SELECT * FROM state_rows ORDER BY entity,id').all(),
      records: db.prepare('SELECT * FROM records ORDER BY collection,id').all(),
      payloads: db
        .prepare('SELECT * FROM record_payloads ORDER BY collection,record_id,kind,payload_key')
        .all(),
    };
  } finally {
    db.close();
  }
}

describe('normalized-storage migrations to schema 6', () => {
  it('backs up the actual schema-2 fixture, removes caches, and preserves authoritative content', () => {
    const filename = fixture();
    const before = image(filename);
    const store = new SqliteStore(filename, initial);
    try {
      expect(store.migration).toMatchObject({ fromVersion: 2, toVersion: 6 });
      const report = store.migration;
      if (!report) throw new Error('expected a migration report');
      expect(report.sourceStateHash).toBe(report.migratedStateHash);
      expect(report.sourceRecordsHash).toBe(report.migratedRecordsHash);
      expect(report.before).toEqual(report.after);
      const backup = image(report.backupPath);
      expect(backup).toEqual(before);
      expect(
        store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'state_snapshot_%'").all(),
      ).toEqual([]);
      expect(store.db.prepare('SELECT count(*) AS count FROM derived_meta').get()?.count).toBe(0);
      expect(
        store.db.prepare("SELECT name FROM sqlite_master WHERE name='history_meta'").get(),
      ).toBeUndefined();
      expect(store.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      store.close();
    }
    const after = image(filename);
    expect(after.version).toBe(6);
    expect(after.state).toEqual(before.state);
    expect(after.records).toEqual(before.records);
    expect(after.payloads).toEqual(before.payloads);
    const reopened = new SqliteStore(filename, initial);
    try {
      expect(reopened.migration).toBeNull();
    } finally {
      reopened.close();
    }
  });

  it('backs up schema 3 before adding the disposable target evidence table', () => {
    const filename = schema3Fixture();
    const before = image(filename);

    const store = new SqliteStore(filename, initial);
    try {
      expect(store.migration).toMatchObject({ fromVersion: 3, toVersion: 6 });
      const report = store.migration;
      if (!report) throw new Error('expected a migration report');
      expect(report.sourceStateHash).toBe(report.migratedStateHash);
      expect(report.sourceRecordsHash).toBe(report.migratedRecordsHash);
      expect(report.before).toEqual(report.after);
      expect(image(report.backupPath)).toEqual(before);
      expect(store.db.prepare('SELECT count(*) AS count FROM target_evidence').get()?.count).toBe(
        0,
      );
      expect(store.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      store.close();
    }
    expect(image(filename).version).toBe(6);
  });

  it('backs up schema 4 before applying the registered alignment record repair', () => {
    const filename = schema4Fixture();
    const db = new DatabaseSync(filename);
    db.prepare(
      "INSERT INTO records(collection,id,json) VALUES('alignments','revision-one','{}')",
    ).run();
    db.close();
    const before = image(filename);
    const store = new SqliteStore(filename, initial, {
      repairRecords: (database) => ({
        changedCount: 1,
        apply() {
          database
            .prepare(
              "UPDATE records SET json=? WHERE collection='alignments' AND id='revision-one'",
            )
            .run('{"repaired":true}');
        },
      }),
    });
    try {
      expect(store.migration).toMatchObject({
        fromVersion: 4,
        toVersion: 6,
        recordRepairCount: 1,
      });
      const report = store.migration;
      if (!report) throw new Error('expected a migration report');
      expect(report.sourceStateHash).toBe(report.migratedStateHash);
      expect(report.sourceRecordsHash).not.toBe(report.migratedRecordsHash);
      expect(image(report.backupPath)).toEqual(before);
      expect(
        store.db
          .prepare("SELECT json FROM records WHERE collection='alignments' AND id='revision-one'")
          .get(),
      ).toEqual({ json: '{"repaired":true}' });
    } finally {
      store.close();
    }
  });

  it('backs up schema 5 before replacing per-projection metadata with an empty registry', () => {
    const filename = schema5Fixture();
    const before = image(filename);
    const store = new SqliteStore(filename, initial);
    try {
      expect(store.migration).toMatchObject({ fromVersion: 5, toVersion: 6 });
      const report = store.migration;
      if (!report) throw new Error('expected a migration report');
      expect(image(report.backupPath)).toEqual(before);
      expect(report.sourceStateHash).toBe(report.migratedStateHash);
      expect(report.sourceRecordsHash).toBe(report.migratedRecordsHash);
      expect(store.db.prepare('SELECT count(*) AS count FROM derived_meta').get()?.count).toBe(0);
      expect(
        store.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE name IN ('history_meta','statistics_projection_meta')",
          )
          .all(),
      ).toEqual([]);
    } finally {
      store.close();
    }
    expect(image(filename).version).toBe(6);
  });

  it.each(['afterBackup', 'afterStateRows', 'afterRecords', 'beforeCommit'] as const)(
    'rolls back schema 3 and source state on %s failure',
    (phase) => {
      const filename = schema3Fixture();
      const before = image(filename);
      expect(
        () =>
          new SqliteStore(filename, initial, {
            migrationFault: (at) => {
              if (at === phase) throw new Error('synthetic schema 3 failure');
            },
          }),
      ).toThrow('旧数据已回滚');
      expect(image(filename)).toEqual(before);
    },
  );

  it.each(['afterBackup', 'afterStateRows', 'afterRecords', 'beforeCommit'] as const)(
    'rolls back source, cache schema and version on %s failure',
    (phase) => {
      const filename = fixture();
      const before = image(filename);
      expect(
        () =>
          new SqliteStore(filename, initial, {
            migrationFault: (at) => {
              if (at === phase) throw new Error('synthetic failure');
            },
          }),
      ).toThrow('旧数据已回滚');
      expect(image(filename)).toEqual(before);
    },
  );
});
