import type { DerivedMeta } from '@listening/storage';
import type { DerivedRebuildProgress, DerivedRebuildTaskOutput } from '@listening/contracts';
import type { Job, Runtime } from '@listening/runtime';
import {
  derivedRebuildProgress,
  hasPendingLocalInference,
  localInferenceBusy,
} from '@listening/runtime';
import { performance } from 'node:perf_hooks';
import {
  derivedWriterYieldMs,
  nextDerivedBatchSize,
  shouldReportDerivedProgress,
} from './derived-rebuild-scheduling.js';

const initialBatchSize = 25;

type ProgressReporter = (progress: DerivedRebuildProgress) => void;

export interface DerivedRebuildClock {
  now(): number;
  sleep(milliseconds: number): Promise<void>;
}

const systemClock: DerivedRebuildClock = {
  now: () => performance.now(),
  sleep: delay,
};

/** Runs bounded commits and yields between batches to user work, local inference, and SQLite writers. */
export async function runDerivedRebuildTask(
  runtime: Runtime,
  job: Job,
  reportProgress: ProgressReporter,
  shouldStop: () => boolean = () => false,
  clock: DerivedRebuildClock = systemClock,
): Promise<DerivedRebuildTaskOutput | { deferred: true }> {
  let batchSize = initialBatchSize;
  let lastProgressReportedAt: number | undefined;
  let currentProjection: string | undefined;
  for (;;) {
    runtime.jobs.assertLease(job.id, job.runId);
    if (shouldStop()) {
      requeue(runtime, job, '服务正在关闭，重建进度已保存', 0);
      return { deferred: true };
    }
    if (hasPendingLocalInference(runtime.store, new Date().toISOString())) {
      requeue(runtime, job, '等待本地识别任务', 300);
      return { deferred: true };
    }

    const hasQueuedWork = runtime.jobs
      .listSummaries()
      .some((task) => task.id !== job.id && task.status === 'queued');
    if (hasQueuedWork) {
      requeue(runtime, job, '等待其他处理任务', 300);
      return { deferred: true };
    }

    if (localInferenceBusy({ store: runtime.store })) {
      await clock.sleep(300);
      continue;
    }

    const result = runtime.store.transaction(() => {
      const transactionStartedAt = clock.now();
      const beforeBatch = runtime.derivedRegistry.status(runtime.store.db);
      const activeProjection = nextProjection(runtime, beforeBatch);
      const projectionChanged = activeProjection !== currentProjection;
      if (projectionChanged) batchSize = initialBatchSize;

      const batch = runtime.derivedRegistry.runBatch(runtime.store.db, batchSize);
      const statuses = batch
        ? beforeBatch.map((status) => (status.name === batch.name ? batch : status))
        : beforeBatch;
      const task = runtime.jobs.getMetadata(job.id);
      const taskActive = task?.status === 'running' && task.runId === job.runId;
      const isComplete = statuses.every((status) => status.state === 'ready');
      const progress = derivedRebuildProgress(statuses);
      const reportedAt = clock.now();
      const phaseComplete = batch?.state === 'ready';
      const progressReported =
        taskActive &&
        shouldReportDerivedProgress(
          lastProgressReportedAt,
          reportedAt,
          isComplete || projectionChanged || phaseComplete,
        );
      if (progressReported) reportProgress(progress);
      currentProjection = activeProjection ?? currentProjection;
      return {
        isComplete,
        taskActive,
        transactionStartedAt,
        progressReported,
        reportedAt,
      };
    });
    const transactionMs = Math.max(0, clock.now() - result.transactionStartedAt);
    batchSize = nextDerivedBatchSize(batchSize, transactionMs);
    if (result.progressReported) lastProgressReportedAt = result.reportedAt;
    if (!result.taskActive) return { deferred: true };
    if (result.isComplete) return { rebuilt: true };

    // Idle in proportion to the previous lock interval so shorter batches do not pay a fixed delay.
    await clock.sleep(derivedWriterYieldMs(transactionMs));
  }
}

function nextProjection(runtime: Runtime, statuses: readonly DerivedMeta[]): string | undefined {
  const states = new Map(statuses.map((status) => [status.name, status.state]));
  return statuses.find((status) => {
    if (status.state === 'ready') return false;
    const definition = runtime.derivedRegistry.definition(status.name);
    if (!definition) throw new Error('派生数据没有注册：' + status.name);
    return (definition.after ?? []).every((dependency) => states.get(dependency) === 'ready');
  })?.name;
}

function requeue(runtime: Runtime, job: Job, stage: string, delayMs: number): void {
  runtime.jobs.update(
    job.id,
    {
      status: 'queued',
      stage,
      nextRunAt: new Date(Date.now() + delayMs).toISOString(),
    },
    job.runId,
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
