import { spawn, type ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { terminateWindowsProcessTree } from '@listening/platform';
import { projectRoot, SHUTDOWN_MESSAGE, type Runtime } from '@listening/runtime';
import { workerEnvironment } from '../../../scripts/worker-environment.mjs';

interface WorkerSupervisorOptions {
  nextRunAt(): number | undefined;
  spawnWorker(): ChildProcess;
  onError(error: unknown): void;
  forceStop?(child: ChildProcess): void | Promise<void>;
  shutdownTimeoutMs?: number;
}

export class WorkerSupervisor {
  private worker?: { child: ChildProcess; exited: Promise<void> };
  private wakeTimer?: NodeJS.Timeout;
  private retryAt = 0;
  private stopping = false;
  private shuttingDown?: Promise<void>;

  constructor(private readonly options: WorkerSupervisorOptions) {}

  ensureRunning(): void {
    if (this.stopping || this.worker) return;
    clearTimeout(this.wakeTimer);
    try {
      const next = this.options.nextRunAt();
      if (next === undefined) return;
      const wait = Math.max(next, this.retryAt) - Date.now();
      if (wait > 0) {
        this.schedule(wait);
        return;
      }
      this.observe(this.options.spawnWorker());
    } catch (error) {
      this.recordFailure(error);
      this.schedule(1000);
    }
  }

  private schedule(wait: number): void {
    this.wakeTimer = setTimeout(() => this.ensureRunning(), Math.min(wait, 2 ** 31 - 1));
    this.wakeTimer.unref();
  }

  private recordFailure(error: unknown): void {
    this.retryAt = Date.now() + 1000;
    this.options.onError(error);
  }

  private observe(child: ChildProcess): void {
    let confirmExit!: () => void;
    const exited = new Promise<void>((resolveExit) => {
      confirmExit = resolveExit;
    });
    this.worker = { child, exited };
    const finished = () => {
      confirmExit();
      if (this.worker?.child !== child) return;
      this.worker = undefined;
      this.ensureRunning();
    };
    child.on('error', (error) => {
      if (!this.stopping) this.recordFailure(error);
      if (child.pid === undefined) finished();
    });
    child.once('exit', (code, signal) => {
      if (!this.stopping && code !== 0)
        this.recordFailure(new Error(`Worker exited (${code ?? signal ?? 'unknown'})`));
      finished();
    });
  }

  stop(): Promise<void> {
    if (this.shuttingDown) return this.shuttingDown;
    this.stopping = true;
    clearTimeout(this.wakeTimer);
    if (!this.worker) return Promise.resolve();
    const { child, exited } = this.worker;
    const timer = setTimeout(() => {
      void Promise.resolve()
        .then(() => (this.options.forceStop ?? forceStop)(child))
        .catch(this.options.onError);
    }, this.options.shutdownTimeoutMs ?? 10_000);
    this.shuttingDown = exited.finally(() => clearTimeout(timer));
    if (child.connected) child.send(SHUTDOWN_MESSAGE, () => {});
    return this.shuttingDown;
  }
}

async function forceStop(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (await terminateWindowsProcessTree(child.pid)) return;
  child.kill('SIGKILL');
}

export function configureWorkerSupervisor(runtime: Runtime, env = process.env) {
  if (env.LISTENING_WORKER_MODE !== 'on-demand') return undefined;
  const root = projectRoot();
  const entry = resolve(root, env.LISTENING_WORKER_ENTRY || join('dist', 'worker.js'));
  return new WorkerSupervisor({
    nextRunAt: () => runtime.jobs.nextWorkerRunAt(),
    spawnWorker: () =>
      spawn(process.execPath, [entry], {
        cwd: root,
        env: workerEnvironment({
          ...env,
          LISTENING_DATA_DIR: runtime.dir,
          LISTENING_CONTROL_STDIO: '0',
          LISTENING_WORKER_IDLE_MS: env.LISTENING_WORKER_IDLE_MS ?? '180000',
        }),
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        windowsHide: true,
      }),
    onError: (error) => console.error('Worker supervisor:', error),
  });
}
