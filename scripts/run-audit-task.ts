import type { Job, Runtime } from '@listening/runtime';

type AuditRunner = { runOnce(): Promise<boolean> };

const terminalStatuses = new Set(['succeeded', 'needs_review', 'failed', 'cancelled']);

/** Drive the worker until the requested task, not unrelated queued work, becomes terminal. */
export async function runAuditTask(
  runtime: Pick<Runtime, 'jobs'>,
  runner: AuditRunner,
  jobId: string,
): Promise<Job> {
  for (;;) {
    const summary = runtime.jobs.getSummary(jobId);
    if (!summary) throw new Error(`Audit task not found: ${jobId}`);
    if (terminalStatuses.has(summary.status)) {
      const completed = runtime.jobs.get(jobId);
      if (!completed) throw new Error(`Audit task disappeared: ${jobId}`);
      return completed;
    }
    if (summary.status === 'draft') throw new Error(`Audit task is still a draft: ${jobId}`);

    const nextRunAt = summary.status === 'queued' ? Date.parse(summary.nextRunAt ?? '') : NaN;
    const delayMs = Number.isFinite(nextRunAt) ? Math.max(0, nextRunAt - Date.now()) : 0;
    if (delayMs > 0) {
      await delay(Math.min(delayMs, 100));
      continue;
    }

    if (!(await runner.runOnce())) await delay(50);
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
