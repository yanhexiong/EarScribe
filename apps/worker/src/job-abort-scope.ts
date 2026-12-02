import type { Job, Runtime } from '@listening/runtime';

/** Stop subprocesses promptly when a task is cancelled, replaced or loses its lease. */
export function jobAbortScope(runtime: Runtime, job: Job) {
  const controller = new AbortController();
  const check = () => {
    try {
      runtime.jobs.assertActive(job.id, job.runId);
    } catch (error) {
      controller.abort(error);
    }
  };
  check();
  const timer = setInterval(check, 200);
  timer.unref();
  return { signal: controller.signal, close: () => clearInterval(timer) };
}
