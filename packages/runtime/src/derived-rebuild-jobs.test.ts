import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import type { TaskSummary } from '@listening/contracts';
import type { Job } from './jobs.js';
import {
  DERIVED_REBUILD_JOB_TYPE,
  derivedRebuildProgress,
  ensureDerivedRebuildJob,
  type DerivedRebuildJobRuntime,
} from './derived-rebuild-jobs.js';

const databases: DatabaseSync[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.close()));

it('deduplicates the rebuild task, preserves same-generation failure, and schedules a new version', () => {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  let version = 'v1';
  const stored = new Map<string, Job>();
  let nextId = 1;
  const runtime: DerivedRebuildJobRuntime<unknown> = {
    store: { db, transaction: (operation) => operation() },
    derivedRegistry: {
      status: () => [
        {
          name: 'history',
          version,
          state: 'stale',
          processed: 0,
          total: 0,
          progressPercent: 0,
        },
      ],
    },
    jobs: {
      enqueue(type, input) {
        const now = new Date().toISOString();
        const job: Job = {
          id: `rebuild-${nextId++}`,
          type,
          status: 'queued',
          stage: '等待处理',
          input,
          createdAt: now,
          updatedAt: now,
          attempts: 0,
          runAttempt: 0,
          checkpoints: {},
          inputVersion: 1,
          history: [],
          events: [],
        };
        stored.set(job.id, job);
        return job;
      },
      listSummaries() {
        return [...stored.values()].map(toSummary);
      },
      get(id) {
        return stored.get(id);
      },
    },
  };

  const first = ensureDerivedRebuildJob(runtime);
  if (!first) throw new Error('期望创建派生数据重建任务');
  const second = ensureDerivedRebuildJob(runtime);
  expect(first?.id).toBe('rebuild-1');
  expect(second?.id).toBe(first?.id);
  expect(stored.size).toBe(1);

  stored.set(first.id, { ...first, status: 'failed' });
  expect(ensureDerivedRebuildJob(runtime)?.status).toBe('failed');
  expect(stored.size).toBe(1);

  version = 'v2';
  expect(ensureDerivedRebuildJob(runtime)?.id).toBe('rebuild-2');
  expect(stored.size).toBe(2);
});

it('reports zero progress before the first count and full progress only after all projections are ready', () => {
  expect(
    derivedRebuildProgress([
      {
        name: 'history',
        state: 'stale',
        processed: 0,
        total: 0,
        progressPercent: 0,
      },
      {
        name: 'statistics',
        state: 'stale',
        processed: 0,
        total: 0,
        progressPercent: 0,
      },
    ]),
  ).toMatchObject({ progressPercent: 0 });
  expect(
    derivedRebuildProgress([
      {
        name: 'history',
        state: 'ready',
        processed: 10,
        total: 10,
        progressPercent: 100,
      },
    ]),
  ).toMatchObject({ progressPercent: 100 });
  expect(DERIVED_REBUILD_JOB_TYPE).toBe('derived_rebuild');
});

function toSummary(job: Job): TaskSummary {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    stage: job.stage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    attempts: job.attempts,
    runAttempt: job.runAttempt,
    inputVersion: job.inputVersion,
    historyCount: job.history.length,
    inputSummary: {},
    checkpointSummary: {},
  };
}
