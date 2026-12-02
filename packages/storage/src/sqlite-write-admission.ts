import { performance } from 'node:perf_hooks';

export interface SqliteExecPort {
  exec(sql: string): void;
}

export interface WriteAdmissionClock {
  now(): number;
  wait(milliseconds: number): void;
}

const retryBusyTimeoutMs = 1;
const retryWaitCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const systemClock: WriteAdmissionClock = {
  now: () => performance.now(),
  wait: (milliseconds) => Atomics.wait(retryWaitCell, 0, 0, milliseconds),
};

export function beginImmediateWrite(
  database: SqliteExecPort,
  readBusyTimeout: () => number,
  clock: WriteAdmissionClock = systemClock,
): void {
  const busyTimeoutMs = readBusyTimeout();
  if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0)
    throw new Error('无法读取SQLite busy_timeout');
  if (busyTimeoutMs === 0) {
    database.exec('BEGIN IMMEDIATE');
    return;
  }

  const deadline = clock.now() + busyTimeoutMs;
  let overrideApplied = false;
  let failed = false;
  let failure: unknown;
  try {
    database.exec(`PRAGMA busy_timeout=${retryBusyTimeoutMs}`);
    overrideApplied = true;
    for (;;) {
      try {
        database.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        const now = clock.now();
        if (!isSqliteBusy(error) || now >= deadline) throw error;
        clock.wait(Math.min(retryBusyTimeoutMs, Math.ceil(deadline - now)));
      }
    }
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    if (overrideApplied) {
      try {
        database.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`);
      } catch (restoreError) {
        if (!failed) throw restoreError;
      }
    }
  }
  if (failed) throw failure;
}

function isSqliteBusy(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'errcode' in error &&
    Reflect.get(error, 'errcode') === 5
  );
}
