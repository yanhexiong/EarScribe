import { createRuntime, watchProcessControl } from '@listening/runtime';
import { JobRunner } from './runner.js';
import { readWorkerIdleMs, runWorkerLoop } from './worker-loop.js';

const controller = new AbortController();
let runner: JobRunner | undefined;
const dispose = watchProcessControl(
  () => {
    controller.abort();
    runner?.requestStop();
  },
  { stdio: process.env.LISTENING_CONTROL_STDIO === '1' },
);

try {
  const runtime = await createRuntime(undefined, {
    desktop: process.env.LISTENING_DESKTOP === '1',
  });
  try {
    runner = new JobRunner(runtime);
    console.log('EarScribe material worker started');
    await runWorkerLoop(() => runner!.runOnce(), {
      idleMs: readWorkerIdleMs(process.env.LISTENING_WORKER_IDLE_MS),
      signal: controller.signal,
      onError: (error) =>
        console.error('Worker:', error instanceof Error ? error.message : 'unknown error'),
    });
  } finally {
    runtime.store.close();
  }
} finally {
  dispose();
}
