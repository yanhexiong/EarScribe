import { pruneCompletedDerivedRebuildTasks } from '@listening/runtime';
import type { JobHandler } from '../job-handler.js';
import { runDerivedRebuildTask } from '../derived-rebuild-task.js';

export const runDerivedRebuild: JobHandler = async (context) => {
  const { runtime, job } = context;
  const result = await runDerivedRebuildTask(
    runtime,
    job,
    (progress) =>
      context.progress('derived_rebuild', '整理历史记录', {
        completedUnits: progress.processed,
        totalUnits: progress.total,
        unit: 'count',
        unitLabel: '条',
        measuredProgress: progress.progressPercent / 100,
      }),
    () => context.stopRequested,
  );
  if (!('deferred' in result))
    context.onSuccess(() => pruneCompletedDerivedRebuildTasks(runtime, job.id));
  return result;
};
