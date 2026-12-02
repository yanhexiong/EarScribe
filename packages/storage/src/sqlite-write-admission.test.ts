import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  beginImmediateWrite,
  type SqliteExecPort,
  type WriteAdmissionClock,
} from './sqlite-write-admission.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

class FakeDatabase implements SqliteExecPort {
  readonly busyTimeouts: number[] = [];
  beginCalls = 0;

  constructor(
    public busyTimeoutMs: number,
    private readonly beginError?: Error & { errcode: number },
  ) {}

  exec(sql: string): void {
    const pragma = /^PRAGMA busy_timeout=(\d+)$/.exec(sql);
    if (pragma) {
      this.busyTimeoutMs = Number(pragma[1]);
      this.busyTimeouts.push(this.busyTimeoutMs);
      return;
    }
    if (sql !== 'BEGIN IMMEDIATE') throw new Error(`unexpected SQL: ${sql}`);
    this.beginCalls += 1;
    if (this.beginError) throw this.beginError;
  }
}

function fakeClock() {
  let currentTime = 0;
  const waits: number[] = [];
  const clock: WriteAdmissionClock = {
    now: () => currentTime,
    wait(milliseconds) {
      waits.push(milliseconds);
      currentTime += milliseconds;
    },
  };
  return { clock, waits };
}

function captureError(operation: () => void): unknown {
  try {
    operation();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('SQLite immediate write admission', () => {
  it('preserves timeout-zero semantics without changing the connection setting', () => {
    const error = Object.assign(new Error('database is locked'), { errcode: 5 });
    const database = new FakeDatabase(0, error);
    const { clock, waits } = fakeClock();

    expect(
      captureError(() => beginImmediateWrite(database, () => database.busyTimeoutMs, clock)),
    ).toBe(error);
    expect(database.beginCalls).toBe(1);
    expect(database.busyTimeouts).toEqual([]);
    expect(waits).toEqual([]);
  });

  it('retries only SQLITE_BUSY until the configured deadline and rethrows the original error', () => {
    const error = Object.assign(new Error('database is locked'), { errcode: 5 });
    const database = new FakeDatabase(3, error);
    const { clock, waits } = fakeClock();

    expect(
      captureError(() => beginImmediateWrite(database, () => database.busyTimeoutMs, clock)),
    ).toBe(error);
    expect(database.beginCalls).toBe(4);
    expect(database.busyTimeouts).toEqual([1, 3]);
    expect(waits).toEqual([1, 1, 1]);
  });

  it.each([
    { errcode: 1, message: 'no such table' },
    { errcode: 6, message: 'database table is locked' },
  ])(
    'does not retry non-BUSY errcode $errcode and restores the timeout',
    ({ errcode, message }) => {
      const error = Object.assign(new Error(message), { errcode });
      const database = new FakeDatabase(50, error);
      const { clock, waits } = fakeClock();

      expect(
        captureError(() => beginImmediateWrite(database, () => database.busyTimeoutMs, clock)),
      ).toBe(error);
      expect(database.beginCalls).toBe(1);
      expect(database.busyTimeouts).toEqual([1, 50]);
      expect(waits).toEqual([]);
    },
  );

  it('restores the current PRAGMA value before the operation on two real connections', () => {
    const directory = mkdtempSync(join(tmpdir(), 'listening-write-admission-'));
    directories.push(directory);
    const filename = join(directory, 'admission.sqlite');
    const holder = new DatabaseSync(filename);
    const contender = new DatabaseSync(filename);
    try {
      holder.exec('CREATE TABLE admission_probe (id INTEGER PRIMARY KEY)');
      contender.exec('PRAGMA busy_timeout=23');
      const busyTimeoutStatement = contender.prepare('PRAGMA busy_timeout');
      const readBusyTimeout = () => {
        const timeout = busyTimeoutStatement.get()?.timeout;
        if (typeof timeout !== 'number') throw new Error('busy_timeout row is invalid');
        return timeout;
      };

      holder.exec('BEGIN IMMEDIATE');
      let currentTime = 0;
      let waits = 0;
      beginImmediateWrite(contender, readBusyTimeout, {
        now: () => currentTime,
        wait(milliseconds) {
          waits += 1;
          currentTime += milliseconds;
          if (waits === 2) holder.exec('COMMIT');
        },
      });

      expect(waits).toBe(2);
      expect(contender.isTransaction).toBe(true);
      expect(readBusyTimeout()).toBe(23);
      contender.exec('ROLLBACK');

      contender.exec('PRAGMA busy_timeout=31');
      beginImmediateWrite(contender, readBusyTimeout, fakeClock().clock);
      expect(contender.isTransaction).toBe(true);
      expect(readBusyTimeout()).toBe(31);
      contender.exec('ROLLBACK');
    } finally {
      if (holder.isTransaction) holder.exec('ROLLBACK');
      if (contender.isTransaction) contender.exec('ROLLBACK');
      contender.close();
      holder.close();
    }
  });
});
