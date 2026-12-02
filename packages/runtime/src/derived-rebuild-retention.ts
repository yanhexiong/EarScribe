import type { SqliteStore } from '@listening/storage';
import type { JobQueue } from './jobs.js';
import { DERIVED_REBUILD_JOB_TYPE } from './derived-rebuild-jobs.js';

export interface DerivedRebuildRetentionRuntime<State> {
  store: Pick<SqliteStore<State>, 'transaction'>;
  jobs: Pick<JobQueue<State>, 'listSummaries' | 'remove'>;
}

/** Keep only the newest completed maintenance task; failures remain available for retry. */
export function pruneCompletedDerivedRebuildTasks<State>(
  runtime: DerivedRebuildRetentionRuntime<State>,
  currentTaskId: string,
): string[] {
  return runtime.store.transaction(() => {
    const tasks = runtime.jobs.listSummaries();
    const current = tasks.find((task) => task.id === currentTaskId);
    if (current?.type !== DERIVED_REBUILD_JOB_TYPE || current.status !== 'succeeded') return [];

    const removed: string[] = [];
    for (const task of tasks) {
      if (
        task.type !== DERIVED_REBUILD_JOB_TYPE ||
        task.status !== 'succeeded' ||
        task.id === currentTaskId
      )
        continue;
      runtime.jobs.remove(task.id);
      removed.push(task.id);
    }
    return removed;
  });
}
