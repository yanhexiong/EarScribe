import type { DatabaseSync } from 'node:sqlite';
import type { DerivedRebuildProgress, DerivedRebuildTaskInput } from '@listening/contracts';
import { calculateDerivedProgress, type DerivedMeta } from '@listening/storage';
import type { Job, JobQueue } from './jobs.js';

export const DERIVED_REBUILD_JOB_TYPE = 'derived_rebuild';

export interface DerivedRegistryStatus {
  status(db: DatabaseSync): Array<
    {
      name: string;
      version: string;
    } & Pick<DerivedMeta, 'state' | 'processed' | 'total' | 'progressPercent'>
  >;
}

export interface DerivedRebuildStore {
  db: DatabaseSync;
  transaction<Result>(operation: () => Result): Result;
}

export interface DerivedRebuildJobRuntime<State> {
  store: DerivedRebuildStore;
  jobs: Pick<JobQueue<State>, 'enqueue' | 'listSummaries' | 'get'>;
  derivedRegistry: DerivedRegistryStatus;
}

/** Idempotently creates one resumable task while any registered projection is incomplete. */
export function ensureDerivedRebuildJob<State>(
  runtime: DerivedRebuildJobRuntime<State>,
): Job | undefined {
  return runtime.store.transaction(() => {
    const statuses = runtime.derivedRegistry.status(runtime.store.db);
    if (!statuses.some((status) => status.state !== 'ready')) return undefined;

    const tasks = runtime.jobs
      .listSummaries()
      .filter((task) => task.type === DERIVED_REBUILD_JOB_TYPE)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const active = tasks.find((task) => task.status === 'queued' || task.status === 'running');
    if (active) return runtime.jobs.get(active.id);

    const generation = statuses.map(({ name, version }) => `${name}:${version}`).join('|');
    const previous = tasks[0];
    const previousJob = previous ? runtime.jobs.get(previous.id) : undefined;
    if (
      previousJob &&
      previousJob.input.generation === generation &&
      (previousJob.status === 'failed' || previousJob.status === 'cancelled')
    )
      return previousJob;

    const input: DerivedRebuildTaskInput = { generation };
    return runtime.jobs.enqueue(DERIVED_REBUILD_JOB_TYPE, input);
  });
}

export function derivedRebuildProgress(
  statuses: ReadonlyArray<
    Pick<DerivedMeta, 'state' | 'processed' | 'total' | 'progressPercent'> & { name?: string }
  >,
): DerivedRebuildProgress {
  return calculateDerivedProgress(statuses);
}
