import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteStore } from './index.js';
describe('SQLite UnitOfWork adapter contract', () => {
  it('commits snapshots and rolls back thrown operations, across connections', () => {
    const dir = mkdtempSync(join(tmpdir(), 'listening-uow-'));
    const filename = join(dir, 'state.sqlite');
    const first = new SqliteStore(filename, () => ({ values: [] as string[] }));
    const second = new SqliteStore(filename, () => ({ values: [] as string[] }));
    try {
      first.runFullSnapshot((s) => s.values.push('one'));
      expect(second.readFullSnapshot().values).toEqual(['one']);
      expect(() =>
        second.runFullSnapshot((s) => {
          s.values.push('bad');
          throw new Error('rollback');
        }),
      ).toThrow('rollback');
      expect(first.readFullSnapshot().values).toEqual(['one']);
      const detached = first.readFullSnapshot();
      detached.values.push('not saved');
      expect(first.readFullSnapshot().values).toEqual(['one']);
    } finally {
      first.close();
      second.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('atomically restores serializable snapshots and preserves collection isolation', () => {
    const store = new SqliteStore(':memory:', () => ({ value: 1 }));
    try {
      store.put('media', 'm', { path: 'm.wav' });
      store.put('backups', 'b', { id: 'b' });
      const snapshot = store.exportData();
      expect(snapshot.records.map((r) => r.collection)).toEqual(['media']);
      store.runFullSnapshot((s) => {
        s.value = 2;
      });
      store.replaceData(snapshot);
      expect(store.readFullSnapshot().value).toBe(1);
      expect(store.get('media', 'm')).toEqual({ path: 'm.wav' });
    } finally {
      store.close();
    }
  });
});
