import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';

it('returns the cold-start level and the shared no-store rebuilding envelope', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-cloze-level-'));
  const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    const ready = await server.inject('/api/v1/learning/cloze-level');
    expect(ready.statusCode).toBe(200);
    expect(ready.json().data).toEqual({
      level: 0.3,
      step: 4,
      basis: { sessions: 0, blanks: 0, updatedAt: null },
      history: [],
    });
    runtime.store.db.prepare("UPDATE derived_meta SET state='stale' WHERE name='statistics'").run();
    const rebuilding = await server.inject('/api/v1/learning/cloze-level');
    expect(rebuilding.statusCode).toBe(200);
    expect(rebuilding.headers['cache-control']).toBe('no-store');
    expect(rebuilding.json()).toMatchObject({ data: null, rebuilding: { progressPercent: 66 } });
    expect(rebuilding.json().rebuilding.message).toContain('整理');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
