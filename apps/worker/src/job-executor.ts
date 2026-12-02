import {
  configuredTaskDiagnosticSanitizer,
  taskErrorSummary,
  taskFailureDetails,
  type Runtime,
  type Job,
} from '@listening/runtime';
import type { WorkerAdapters } from './worker-adapters.js';
import { createJobContext, type JobContextOperations } from './job-context.js';
import { getJobHandler } from './job-handlers.js';
import {
  importAcquiredTranslation,
  summarizeAcquiredTranslationOutput,
} from './acquired-translation.js';
import { z } from 'zod';

export async function executeClaimedJob(
  runtime: Runtime,
  adapters: WorkerAdapters,
  job: Job,
  operations: Omit<JobContextOperations, 'onSuccess'>,
): Promise<boolean> {
  const { jobs } = runtime;
  const timer = setInterval(() => jobs.heartbeat(job.id, job.runId!), 15000);
  let afterSuccess: (() => void) | undefined;
  const context = createJobContext(runtime, adapters, job, {
    ...operations,
    onSuccess: (callback) => {
      afterSuccess = callback;
    },
  });
  try {
    const cachedSourceOutput = readAcquiredSourceOutput(job.checkpoints.acquiredSourceOutput);
    let output =
      job.input.translation !== undefined && cachedSourceOutput
        ? cachedSourceOutput
        : await getJobHandler(job.type)(context);
    if (job.input.translation !== undefined) context.checkpoint('acquiredSourceOutput', output);
    output = await importAcquiredTranslation(context, output);
    output = summarizeAcquiredTranslationOutput(job.type, output);
    completeClaimedJob(runtime, job, output, operations, afterSuccess);
  } catch (error) {
    failClaimedJob(runtime, job, error, operations);
  } finally {
    clearInterval(timer);
  }
  return true;
}

function readAcquiredSourceOutput(value: unknown): unknown | undefined {
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  if (!parsed.success) return undefined;
  const output = parsed.data;
  return typeof output.revisionId === 'string' || typeof output.materialId === 'string'
    ? output
    : undefined;
}

function completeClaimedJob(
  runtime: Runtime,
  job: Job,
  output: unknown,
  operations: Omit<JobContextOperations, 'onSuccess'>,
  afterSuccess: (() => void) | undefined,
): void {
  const needsReview = isNeedsReview(output);
  const reviewReason = readTranslationImportError(output);
  runtime.store.transaction(() => {
    const current = runtime.jobs.getSummary(job.id);
    if (current?.status !== 'running' || current.runId !== job.runId) return;
    operations.finishCurrentProgress('completed');
    const latest = runtime.jobs.getSummary(job.id);
    if (latest?.status !== 'running' || latest.runId !== job.runId) return;
    runtime.jobs.update(
      job.id,
      {
        status: needsReview ? 'needs_review' : 'succeeded',
        stage: needsReview ? (reviewReason ?? needsReviewStage(job.type)) : '处理完成',
        ...(reviewReason ? { error: reviewReason } : {}),
        output,
      },
      job.runId,
    );
    if (!needsReview) afterSuccess?.();
  });
}

function needsReviewStage(jobType: string): string {
  return jobType === 'align' ? '音文对齐完成，请在共享时间轴试听校对各段边界' : '请校对材料后发布';
}

function readTranslationImportError(output: unknown): string | undefined {
  const parsed = z.record(z.string(), z.unknown()).safeParse(output);
  if (!parsed.success || typeof parsed.data.translationImportError !== 'string') return undefined;
  return parsed.data.translationImportError;
}

function failClaimedJob(
  runtime: Runtime,
  job: Job,
  error: unknown,
  operations: Omit<JobContextOperations, 'onSuccess'>,
): void {
  const current = runtime.jobs.getSummary(job.id);
  if (!ownsActiveLease(current, job)) return;
  const sanitize = configuredTaskDiagnosticSanitizer(runtime.dir);
  const failure = taskFailureDetails(
    error,
    { stage: current.stage, at: new Date().toISOString() },
    sanitize,
  );
  const message = taskErrorSummary(failure.message, sanitize);
  const retryable = isRetryable(error);
  operations.finishCurrentProgress(retryable ? 'warning' : 'failed', message);
  const latest = runtime.jobs.getSummary(job.id);
  if (!ownsActiveLease(latest, job)) return;
  if (retryable && current.runAttempt < 3 && !current.checkpointSummary.externalPending) {
    runtime.jobs.update(
      job.id,
      {
        status: 'queued',
        stage: '临时错误，稍后重试',
        error: message,
        failure,
        nextRunAt: new Date(Date.now() + 2000 * 2 ** (current.runAttempt - 1)).toISOString(),
      },
      job.runId,
    );
    return;
  }
  runtime.jobs.update(
    job.id,
    { status: 'failed', stage: '处理失败', error: message, failure },
    job.runId,
  );
}

function ownsActiveLease(
  current: ReturnType<Runtime['jobs']['getSummary']>,
  job: Job,
): current is NonNullable<typeof current> {
  return Boolean(
    current?.status === 'running' &&
    current.runId === job.runId &&
    current.leaseUntil &&
    current.leaseUntil > new Date().toISOString(),
  );
}

function isRetryable(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'retryable' in error && error.retryable === true
  );
}

function isNeedsReview(output: unknown): boolean {
  return (
    typeof output === 'object' &&
    output !== null &&
    'needsReview' in output &&
    Boolean(output.needsReview)
  );
}
