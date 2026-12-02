import { ProviderError } from '@listening/providers';
import type { TaskProgress, TaskProgressStep, TaskProgressStepStatus } from '@listening/contracts';
import { ensureDerivedRebuildJob, type Job, type Runtime } from '@listening/runtime';
import { executeClaimedJob } from './job-executor.js';
import { defaultAdapters, type WorkerAdapters } from './worker-adapters.js';

export { defaultAdapters } from './worker-adapters.js';
export type { WorkerAdapters } from './worker-adapters.js';
export class JobRunner {
  private stopRequested = false;

  constructor(
    readonly runtime: Runtime,
    readonly adapters: WorkerAdapters = defaultAdapters(runtime.dir),
  ) {}

  requestStop(): void {
    this.stopRequested = true;
  }

  async runOnce(): Promise<boolean> {
    const { jobs } = this.runtime;
    ensureDerivedRebuildJob(this.runtime);
    const job = jobs.claim();
    if (!job) return false;
    return executeClaimedJob(this.runtime, this.adapters, job, {
      stopRequested: () => this.stopRequested,
      checkpoint: (key, value) => this.checkpoint(job, key, value),
      progress: (key, label, patch) => this.progress(job, key, label, patch),
      finishStep: (key, detail, status) => this.finishStep(job, key, detail, status),
      finishCurrentProgress: (status, detail) => this.finishCurrentProgress(job, status, detail),
      external: (step, operation) => this.external(job, step, operation),
    });
  }

  private checkpoint(job: Job, key: string, value: unknown) {
    this.runtime.jobs.checkpoint(job.id, key, value, job.runId);
    job.checkpoints[key] = value;
  }
  private progress(
    job: Job,
    key: string,
    label: string,
    update: Partial<Omit<TaskProgressStep, 'key' | 'label' | 'startedAt' | 'updatedAt'>> = {},
  ): void {
    const now = new Date().toISOString();
    const stored = this.runtime.jobs.getProgress(job.id);
    const previous = stored?.runId === job.runId ? stored : undefined;
    const existing = previous?.steps.find((step) => step.key === key);
    const status = update.status ?? 'running';
    const step: TaskProgressStep = {
      ...existing,
      ...update,
      key,
      label,
      status,
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      ...(status === 'running' ? { finishedAt: undefined } : { finishedAt: now }),
    };
    const steps = previous ? [...previous.steps] : [];
    const index = steps.findIndex((item) => item.key === key);
    if (index === -1) steps.push(step);
    else steps[index] = step;
    const progress: TaskProgress = {
      runId: job.runId!,
      startedAt: previous?.startedAt ?? job.runStartedAt ?? now,
      updatedAt: now,
      currentStepKey: key,
      steps: steps.slice(-160),
    };
    this.runtime.jobs.updateProgress(job.id, { stage: label, progress }, job.runId!);
    job.progress = progress;
    job.stage = label;
  }
  private finishStep(
    job: Job,
    key: string,
    detail?: string,
    status: Exclude<TaskProgressStepStatus, 'running'> = 'completed',
  ): void {
    const progress = this.runtime.jobs.getProgress(job.id);
    const step =
      progress && progress.runId === job.runId
        ? progress.steps.find((item) => item.key === key)
        : null;
    if (!step) return;
    this.progress(job, key, step.label, { ...step, status, detail: detail ?? step.detail });
  }
  private finishCurrentProgress(
    job: Job,
    status: Exclude<TaskProgressStepStatus, 'running'>,
    detail?: string,
  ): void {
    const progress = this.runtime.jobs.getProgress(job.id);
    if (!progress || progress.runId !== job.runId) return;
    const step = progress.steps.find((item) => item.key === progress.currentStepKey);
    if (!step || step.status !== 'running') return;
    this.progress(job, step.key, step.label, { ...step, status, detail: detail ?? step.detail });
  }
  private async external<T>(job: Job, step: string, operation: () => Promise<T>): Promise<T> {
    if (job.checkpoints[step]) return job.checkpoints[step] as T;
    this.checkpoint(job, 'externalPending', true);
    try {
      const result = await operation();
      this.checkpoint(job, step, result);
      this.checkpoint(job, 'externalPending', false);
      return result;
    } catch (error) {
      if (error instanceof ProviderError && !['network', 'timeout'].includes(error.kind))
        this.checkpoint(job, 'externalPending', false);
      throw error;
    }
  }
}
