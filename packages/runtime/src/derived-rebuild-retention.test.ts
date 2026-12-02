import { afterEach, expect, it } from 'vitest';
import { SqliteStore } from '@listening/storage';
import { JobQueue } from './jobs.js';
import { pruneCompletedDerivedRebuildTasks } from './derived-rebuild-retention.js';

const stores: SqliteStore<Record<string, unknown>>[] = [];
afterEach(() => stores.splice(0).forEach((store) => store.close()));

it('keeps the newest completed rebuild while retaining failed and queued maintenance tasks', () => {
  const store = new SqliteStore<Record<string, unknown>>(':memory:', () => ({}));
  stores.push(store);
  const jobs = new JobQueue(store);
  const runtime = { store, jobs };
  const older = jobs.enqueue('derived_rebuild', { generation: 'v1' });
  jobs.update(older.id, { status: 'succeeded' });
  const failed = jobs.enqueue('derived_rebuild', { generation: 'v2' });
  jobs.update(failed.id, { status: 'failed', error: 'fixture failure' });
  const queued = jobs.enqueue('derived_rebuild', { generation: 'v3' });
  const newest = jobs.enqueue('derived_rebuild', { generation: 'v4' });
  jobs.update(newest.id, { status: 'succeeded' });

  expect(pruneCompletedDerivedRebuildTasks(runtime, newest.id)).toEqual([older.id]);
  expect(jobs.get(older.id)).toBeUndefined();
  expect(jobs.get(newest.id)?.status).toBe('succeeded');
  expect(jobs.get(failed.id)).toMatchObject({ status: 'failed', error: 'fixture failure' });
  expect(jobs.get(queued.id)?.status).toBe('queued');
});

it('does not delete completed cards before a rebuild succeeds', () => {
  const store = new SqliteStore<Record<string, unknown>>(':memory:', () => ({}));
  stores.push(store);
  const jobs = new JobQueue(store);
  const older = jobs.enqueue('derived_rebuild', { generation: 'v1' });
  jobs.update(older.id, { status: 'succeeded' });
  const current = jobs.enqueue('derived_rebuild', { generation: 'v2' });

  expect(pruneCompletedDerivedRebuildTasks({ store, jobs }, current.id)).toEqual([]);
  expect(jobs.get(older.id)?.status).toBe('succeeded');
  expect(jobs.get(current.id)?.status).toBe('queued');
});
