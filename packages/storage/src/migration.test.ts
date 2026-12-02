import { decodeJobRecord } from '@listening/runtime';
import { runtimeRecordDecoders } from '@listening/runtime';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEmptyState, type AppState, type TaskRecord } from '@listening/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION } from './schema.js';
import { SqliteStore } from './index.js';

const timestamp = '2026-10-29T00:00:00.000Z';
const createdDirectories: string[] = [];

function createDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'listening-storage-migration-'));
  createdDirectories.push(directory);
  return directory;
}

function initialState(): AppState {
  return createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: timestamp });
}

function legacyTask(): Record<string, unknown> {
  return {
    id: 'legacy-task-id',
    type: 'subtitle_ocr',
    status: 'succeeded',
    stage: '处理完成',
    input: { materialId: 'material-1', title: 'Synthetic subtitle task' },
    output: {
      materialId: 'material-1',
      revisionId: 'revision-1',
      segmentCount: 1,
      text: 'Private output content',
    },
    error: 'stale previous error',
    createdAt: timestamp,
    updatedAt: timestamp,
    attempts: 1,
    checkpoints: {
      externalPending: false,
      frameEvidence: [{ text: 'Synthetic frame evidence' }],
    },
  };
}

function seedLegacyDatabase(filename: string, records = true): void {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      CREATE TABLE application_state (
        id INTEGER PRIMARY KEY CHECK(id=1),
        revision INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE records (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY(collection,id)
      );
      PRAGMA user_version=1;
    `);
    db.prepare('INSERT INTO application_state(id,revision,json) VALUES(1,0,?)').run(
      JSON.stringify(initialState()),
    );
    if (records) {
      db.prepare('INSERT INTO records(collection,id,json) VALUES(?,?,?)').run(
        'jobs',
        'legacy-task-id',
        JSON.stringify(legacyTask()),
      );
      db.prepare('INSERT INTO records(collection,id,json) VALUES(?,?,?)').run(
        'preferences',
        'local',
        JSON.stringify({ theme: 'dark' }),
      );
    }
  } finally {
    db.close();
  }
}

function inspectLegacyDatabase(filename: string): {
  version: number;
  stateJson: string;
  records: number;
  hasV2: boolean;
} {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const versionRow = db.prepare('PRAGMA user_version').get();
    const stateRow = db.prepare('SELECT json FROM application_state WHERE id=1').get();
    const recordRow = db.prepare('SELECT COUNT(*) AS count FROM records').get();
    const v2Table = db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='state_rows'")
      .get();
    if (
      !versionRow ||
      typeof versionRow.user_version !== 'number' ||
      !stateRow ||
      typeof stateRow.json !== 'string' ||
      !recordRow ||
      typeof recordRow.count !== 'number'
    )
      throw new Error('invalid synthetic legacy database');
    return {
      version: versionRow.user_version,
      stateJson: stateRow.json,
      records: recordRow.count,
      hasV2: Boolean(v2Table),
    };
  } finally {
    db.close();
  }
}

interface MigrationProcessOptions {
  barrierDirectory?: string;
  startedFile?: string;
  completedFile?: string;
}

function startMigrationProcess(
  filename: string,
  options: MigrationProcessOptions = {},
): Promise<{ code: number | null; stderr: string }> {
  const program = `
    import { existsSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createEmptyState } from '@listening/contracts';
    import { SqliteStore } from '@listening/storage';

    const barrierDirectory = process.env.STORAGE_MIGRATION_TEST_BARRIER;
    const startedFile = process.env.STORAGE_MIGRATION_TEST_STARTED;
    if (startedFile) writeFileSync(startedFile, 'started');
    const store = new SqliteStore(
      process.env.STORAGE_MIGRATION_TEST_DB,
      () => createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: '2026-10-29T00:00:00.000Z' }),
      {
        migrationFault(phase) {
          if (barrierDirectory && phase === 'afterBackup') {
            writeFileSync(join(barrierDirectory, 'backup-ready'), 'ready');
            const wait = new Int32Array(new SharedArrayBuffer(4));
            while (!existsSync(join(barrierDirectory, 'release'))) Atomics.wait(wait, 0, 0, 10);
          }
        },
      },
    );
    store.close();
    if (process.env.STORAGE_MIGRATION_TEST_COMPLETED)
      writeFileSync(process.env.STORAGE_MIGRATION_TEST_COMPLETED, 'completed');
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', program],
      {
        cwd: process.cwd(),
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          STORAGE_MIGRATION_TEST_DB: filename,
          STORAGE_MIGRATION_TEST_BARRIER: options.barrierDirectory ?? '',
          STORAGE_MIGRATION_TEST_STARTED: options.startedFile ?? '',
          STORAGE_MIGRATION_TEST_COMPLETED: options.completedFile ?? '',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(timeout);
      resolve({ code, stderr });
    });
  });
}

async function waitForFile(path: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for barrier: ${path}`);
}

afterEach(() => {
  for (const directory of createdDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('SQLite schema migration', () => {
  it('backs up v1 privately, migrates records transactionally, and restores old logical backups', () => {
    const directory = createDirectory();
    const filename = join(directory, 'legacy.sqlite');
    seedLegacyDatabase(filename);

    const store = new SqliteStore(filename, initialState);
    try {
      expect(store.migration).toMatchObject({
        fromVersion: 1,
        toVersion: CURRENT_SCHEMA_VERSION,
        before: { records: 2 },
        after: { records: 2 },
        jobDefaults: { inputVersion: 1, runAttempt: 1, events: 1, history: 1 },
      });
      expect(store.migration?.jobDefaults.staleErrorsArchived).toBe(1);
      expect(store.db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
      if (process.platform !== 'win32') {
        expect(statSync(store.migration!.backupPath).mode & 0o777).toBe(0o600);
        expect(statSync(join(directory, 'migration-backups')).mode & 0o777).toBe(0o700);
      }
      expect(store.get('preferences', 'local', runtimeRecordDecoders.preferences)).toEqual({
        theme: 'dark',
      });
      const migratedJob = store.get('jobs', 'legacy-task-id', decodeJobRecord);
      expect(migratedJob).toMatchObject({
        inputVersion: 1,
        runAttempt: 0,
        events: [],
        history: [expect.objectContaining({ error: 'stale previous error' })],
        checkpoints: {
          externalPending: false,
          frameEvidence: [{ text: 'Synthetic frame evidence' }],
        },
        output: { revisionId: 'revision-1', text: 'Private output content' },
      });
      expect(migratedJob?.error).toBeUndefined();

      const backupDb = new DatabaseSync(store.migration!.backupPath, { readOnly: true });
      try {
        expect(backupDb.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
        expect(backupDb.prepare('SELECT COUNT(*) AS count FROM application_state').get()).toEqual({
          count: 1,
        });
      } finally {
        backupDb.close();
      }

      const legacyBackup = {
        schemaVersion: 1 as const,
        state: initialState(),
        records: [
          { collection: 'preferences', id: 'local', json: JSON.stringify({ theme: 'dark' }) },
        ],
      };
      const restored = new SqliteStore(':memory:', initialState);
      try {
        restored.replaceData(legacyBackup);
        expect(restored.readFullSnapshot()).toEqual(legacyBackup.state);
        expect(restored.get('preferences', 'local')).toEqual({ theme: 'dark' });
      } finally {
        restored.close();
      }
    } finally {
      store.close();
    }
  });

  it('rolls back all schema writes and leaves v1 data intact after an injected migration failure', () => {
    const directory = createDirectory();
    const filename = join(directory, 'legacy.sqlite');
    seedLegacyDatabase(filename);
    const original = inspectLegacyDatabase(filename);

    expect(
      () =>
        new SqliteStore(filename, initialState, {
          migrationFault(phase) {
            if (phase === 'afterRecords') throw new Error('synthetic failure');
          },
        }),
    ).toThrow(/数据库升级失败.*旧数据已回滚/u);

    expect(inspectLegacyDatabase(filename)).toEqual(original);
  });

  it('checks the actual backup image before migrating rather than rereading the source', () => {
    const directory = createDirectory();
    const filename = join(directory, 'legacy.sqlite');
    seedLegacyDatabase(filename, false);
    const original = inspectLegacyDatabase(filename);
    expect(
      () =>
        new SqliteStore(filename, initialState, {
          migrationFault(phase) {
            if (phase !== 'afterBackup') return;
            const folder = join(directory, 'migration-backups');
            const path = join(folder, readdirSync(folder)[0]!);
            const damagedBackup = new DatabaseSync(path);
            try {
              damagedBackup
                .prepare('UPDATE application_state SET json=? WHERE id=1')
                .run(JSON.stringify({ ...initialState(), stateVersion: 99 }));
            } finally {
              damagedBackup.close();
            }
          },
        }),
    ).toThrow(/迁移前备份.*旧数据快照不一致/u);
    expect(inspectLegacyDatabase(filename)).toEqual(original);
  });

  it('does not change a v1 database when a private migration backup cannot be created', () => {
    const directory = createDirectory();
    const filename = join(directory, 'legacy.sqlite');
    seedLegacyDatabase(filename, false);
    const original = inspectLegacyDatabase(filename);
    writeFileSync(join(directory, 'migration-backups'), 'blocks backup directory');

    expect(() => new SqliteStore(filename, initialState)).toThrow(/创建迁移前SQLite备份失败/u);
    expect(inspectLegacyDatabase(filename)).toEqual(original);
  });

  it('serializes two v1 openers behind the database write lock and keeps one pre-migration backup', async () => {
    const directory = createDirectory();
    const filename = join(directory, 'legacy.sqlite');
    const barrierDirectory = join(directory, 'barrier');
    mkdirSync(barrierDirectory);
    seedLegacyDatabase(filename, false);
    const firstCompleted = join(directory, 'first-completed');
    const secondStarted = join(directory, 'second-started');
    const secondCompleted = join(directory, 'second-completed');
    const releaseFile = join(barrierDirectory, 'release');
    const firstProcess = startMigrationProcess(filename, {
      barrierDirectory,
      completedFile: firstCompleted,
    });
    let secondProcess: Promise<{ code: number | null; stderr: string }> | undefined;
    let results: Array<{ code: number | null; stderr: string }> | undefined;
    try {
      await waitForFile(join(barrierDirectory, 'backup-ready'));
      expect(readdirSync(join(directory, 'migration-backups'))).toHaveLength(1);
      secondProcess = startMigrationProcess(filename, {
        startedFile: secondStarted,
        completedFile: secondCompleted,
      });
      await waitForFile(secondStarted);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(existsSync(secondCompleted)).toBe(false);
      expect(readdirSync(join(directory, 'migration-backups'))).toHaveLength(1);

      writeFileSync(releaseFile, 'release');
      results = await Promise.all([firstProcess, secondProcess]);
    } finally {
      if (!existsSync(releaseFile)) writeFileSync(releaseFile, 'release');
      const pending = secondProcess ? [firstProcess, secondProcess] : [firstProcess];
      await Promise.allSettled(pending);
    }

    expect(results).toEqual([
      expect.objectContaining({ code: 0, stderr: '' }),
      expect.objectContaining({ code: 0, stderr: '' }),
    ]);
    expect(existsSync(firstCompleted)).toBe(true);
    expect(existsSync(secondCompleted)).toBe(true);
    expect(existsSync(`${filename}.migration.lock`)).toBe(false);
    const backupDirectory = join(directory, 'migration-backups');
    const backups = readdirSync(backupDirectory).filter((name) => name.endsWith('.sqlite'));
    expect(backups).toHaveLength(1);
    const backup = new DatabaseSync(join(backupDirectory, backups[0]!), { readOnly: true });
    try {
      expect(backup.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
      expect(backup.prepare('SELECT json FROM application_state WHERE id=1').get()).toEqual({
        json: JSON.stringify(initialState()),
      });
      expect(backup.prepare('SELECT COUNT(*) AS count FROM records').get()).toEqual({ count: 0 });
    } finally {
      backup.close();
    }

    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: CURRENT_SCHEMA_VERSION,
      });
      expect(
        db.prepare("SELECT 1 FROM sqlite_master WHERE name='application_state'").get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  }, 30_000);

  it('rejects a future schema before touching its contents', () => {
    const directory = createDirectory();
    const filename = join(directory, 'future.sqlite');
    const db = new DatabaseSync(filename);
    db.exec(`PRAGMA user_version=${CURRENT_SCHEMA_VERSION + 1}`);
    db.close();

    expect(() => new SqliteStore(filename, initialState)).toThrow(
      '数据库版本高于当前程序，无法安全打开',
    );
    const check = new DatabaseSync(filename, { readOnly: true });
    try {
      expect(check.prepare('PRAGMA user_version').get()).toEqual({
        user_version: CURRENT_SCHEMA_VERSION + 1,
      });
      expect(
        check.prepare("SELECT 1 FROM sqlite_master WHERE name='state_meta'").get(),
      ).toBeUndefined();
    } finally {
      check.close();
    }
  });
});
