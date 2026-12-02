import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { terminateWindowsProcessTree } from '@listening/platform';

export interface JsonLineMessage {
  id?: string;
  event?: string;
  [key: string]: unknown;
}

interface ProcessConfig {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  idleMs: number;
  startError: string;
  stdinError: string;
  exitError: string;
}

interface PendingRequest {
  resolve: (message: JsonLineMessage) => void;
  reject: (error: Error) => void;
  onProgress?: (message: JsonLineMessage) => void;
  signal?: AbortSignal;
  abort?: () => void;
  timeout?: ReturnType<typeof setTimeout>;
}

/** Owns one reusable local JSON Lines worker and all of its in-flight requests. */
export class LocalJsonLineProcess {
  private child: ChildProcessWithoutNullStreams | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly pending = new Map<string, PendingRequest>();
  private stopping: Promise<void> | undefined;
  private stoppingError: Error | undefined;

  constructor(private readonly config: ProcessConfig) {}

  async request(input: {
    id: string;
    message: JsonLineMessage;
    signal?: AbortSignal;
    timeoutMs: number;
    timeoutMessage?: string;
    onProgress?: (message: JsonLineMessage) => void;
  }): Promise<JsonLineMessage> {
    input.signal?.throwIfAborted();
    if (this.stopping) await this.stopping;
    input.signal?.throwIfAborted();
    if (this.pending.has(input.id)) return Promise.reject(new Error('本地推理请求编号重复'));
    clearTimeout(this.idle);
    this.start();

    return new Promise((resolve, reject) => {
      const abort = () => {
        const reason = input.signal?.reason;
        void this.stop(
          reason instanceof Error ? reason : new DOMException('本地推理已取消', 'AbortError'),
        );
      };
      const timer = setTimeout(
        () => void this.stop(new Error(input.timeoutMessage ?? '本地推理超时')),
        input.timeoutMs,
      );
      const pending: PendingRequest = {
        resolve,
        reject,
        onProgress: input.onProgress,
        signal: input.signal,
        abort,
        timeout: timer,
      };
      this.pending.set(input.id, pending);
      input.signal?.addEventListener('abort', abort, { once: true });
      const child = this.child;
      if (!child) {
        void this.stop(new Error(this.config.exitError));
        return;
      }
      child.stdin.write(JSON.stringify(input.message) + '\n', (error) => {
        if (error && this.pending.has(input.id)) void this.stop(new Error(this.config.stdinError));
      });
    });
  }

  close(error = new Error(this.config.exitError)): void {
    clearTimeout(this.idle);
    void this.stop(error);
  }

  shutdown(error = new Error(this.config.exitError)): Promise<void> {
    clearTimeout(this.idle);
    return this.stop(error);
  }

  private start(): void {
    if (this.child) return;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.config.command, this.config.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: this.config.env,
        detached: process.platform !== 'win32',
      });
    } catch {
      this.rejectPending(new Error(this.config.startError));
      throw new Error(this.config.startError);
    }
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (line) => this.receive(line));
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => this.stop(new Error(this.config.stdinError)));
    child.on('error', () => this.stop(new Error(this.config.startError)));
    child.on('exit', () => {
      if (this.child === child) this.stop(new Error(this.config.exitError));
    });
  }

  private receive(line: string): void {
    if (this.stopping) return;
    let message: JsonLineMessage;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isMessage(parsed)) throw new Error('invalid worker response');
      message = parsed;
    } catch {
      this.stop(new Error(this.config.exitError));
      return;
    }
    if (!message.id) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    if (message.event === 'progress') {
      try {
        pending.onProgress?.(message);
      } catch (error) {
        void this.stop(error instanceof Error ? error : new Error('本地推理进度回调执行失败。'));
      }
      return;
    }
    this.pending.delete(message.id);
    this.finishRequest(pending);
    pending.resolve(message);
  }

  private stop(error: Error): Promise<void> {
    if (this.stopping) return this.stopping;
    const child = this.child;
    this.child = null;
    if (!child) {
      this.rejectPending(error);
      return Promise.resolve();
    }
    this.stoppingError = error;
    this.stopping = this.terminate(child)
      .then(() => this.rejectPending(this.stoppingError ?? error))
      .finally(() => {
        this.stopping = undefined;
        this.stoppingError = undefined;
      });
    return this.stopping;
  }

  private async terminate(child: ChildProcessWithoutNullStreams): Promise<void> {
    if (process.platform !== 'win32' && child.pid) {
      signalProcessGroup(child.pid, 'SIGTERM');
      if (await waitForProcessGroup(child.pid, 450)) return;
      signalProcessGroup(child.pid, 'SIGKILL');
      await waitForProcessGroup(child.pid, 550);
      return;
    }
    if (process.platform === 'win32' && child.pid) {
      const treeStopped = await terminateWindowsProcessTree(child.pid);
      if (treeStopped && (await waitForChild(child, 450))) return;
    }
    child.kill('SIGTERM');
    if (await waitForChild(child, 450)) return;
    child.kill('SIGKILL');
    await waitForChild(child, 550);
  }

  private rejectPending(error: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const request of pending) {
      this.finishRequest(request);
      request.reject(error);
    }
  }

  private finishRequest(request: PendingRequest): void {
    if (request.timeout) clearTimeout(request.timeout);
    if (request.abort) request.signal?.removeEventListener('abort', request.abort);
    if (!this.pending.size && this.child) {
      this.idle = setTimeout(() => this.close(), this.config.idleMs);
      this.idle.unref?.();
    }
  }
}

function signalProcessGroup(processGroupId: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-processGroupId, signal);
  } catch {
    // ESRCH means the group already exited; no other process group is targeted.
  }
}

async function waitForProcessGroup(processGroupId: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (processGroupExists(processGroupId) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  return !processGroupExists(processGroupId);
}

function processGroupExists(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code !== 'ESRCH';
  }
}

async function waitForChild(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  return child.exitCode !== null || child.signalCode !== null;
}

function isMessage(value: unknown): value is JsonLineMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if ('id' in value && value.id !== undefined && typeof value.id !== 'string') return false;
  if ('event' in value && value.event !== undefined && typeof value.event !== 'string')
    return false;
  return true;
}
