import type { JobHandler } from '../job-handler.js';

export const runBackup: JobHandler = async (context) => {
  const { runtime, job } = context;
  context.progress('backup', '打包并校验完整备份');
  const controller = new AbortController();
  const cancellation = setInterval(() => {
    try {
      runtime.jobs.assertLease(job.id, job.runId);
    } catch {
      controller.abort();
    }
  }, 250);
  cancellation.unref?.();
  try {
    runtime.jobs.assertLease(job.id, job.runId);
    const result = await runtime.backups.create({
      signal: controller.signal,
      beforeCommit: () => runtime.jobs.assertLease(job.id, job.runId),
    });
    runtime.jobs.assertLease(job.id, job.runId);
    return result;
  } finally {
    clearInterval(cancellation);
  }
};
