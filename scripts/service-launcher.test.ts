import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchServices, SERVER_READY_MESSAGE } from './service-launcher.mjs';

class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  connected = true;
  kills: string[] = [];
  messages: unknown[] = [];

  kill(signal = 'SIGTERM'): boolean {
    this.kills.push(signal);
    return true;
  }

  send(message: unknown, callback?: (error: Error | null) => void): boolean {
    this.messages.push(message);
    callback?.(null);
    return true;
  }

  exit(code: number | null, signal: string | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.connected = false;
    this.emit('exit', code, signal);
  }
}

class FakeSignals extends EventEmitter {
  exitCode?: number;
}

afterEach(() => vi.useRealTimers());

function createHarness(
  options: { throwOnSpawn?: number; onServerReady?: () => void; onDemand?: boolean } = {},
) {
  const children: FakeChild[] = [];
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
  const errors: unknown[] = [];
  const signals = new FakeSignals();
  const spawnProcess = vi.fn(
    (command: string, args: string[], spawnOptions: Record<string, unknown>) => {
      if (calls.length === options.throwOnSpawn) throw new Error('spawn failed');
      const child = new FakeChild();
      calls.push({ command, args, options: spawnOptions });
      children.push(child);
      return child;
    },
  );
  const launcher = launchServices({
    root: '/project',
    serverEnv: {
      LISTENING_PORT: '4405',
      ...(options.onDemand ? { LISTENING_WORKER_MODE: 'on-demand' } : {}),
    },
    workerEnv: { WORKER_MARKER: 'worker-env' },
    spawnProcess,
    signalSource: signals,
    onError: (error) => errors.push(error),
    onServerReady: options.onServerReady,
  });
  return { calls, children, errors, launcher, signals, spawnProcess };
}

describe('service launcher', () => {
  it('starts one worker only after the server sends the ready message', () => {
    const onServerReady = vi.fn();
    const { calls, children } = createHarness({ onServerReady });
    const [server] = children;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.at(-1)).toBe(resolve('/project', 'dist/server.js'));
    expect(calls[0]?.options).toMatchObject({
      env: { LISTENING_PORT: '4405' },
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });

    server?.emit('message', { type: 'other-message', protocol: 1 });
    expect(calls).toHaveLength(1);

    server?.emit('message', SERVER_READY_MESSAGE);
    expect(calls).toHaveLength(2);
    expect(onServerReady).toHaveBeenCalledTimes(1);
    expect(calls[1]?.args.at(-1)).toBe(resolve('/project', 'dist/worker.js'));
    expect(calls[1]?.options).toMatchObject({
      env: { WORKER_MARKER: 'worker-env' },
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });

    server?.emit('message', SERVER_READY_MESSAGE);
    expect(calls).toHaveLength(2);
  });

  it('never starts the worker if the server exits before readiness', () => {
    const { calls, children, signals } = createHarness();
    children[0]?.exit(1);

    expect(calls).toHaveLength(1);
    expect(signals.exitCode).toBe(1);
  });

  it('leaves worker ownership with the server in on-demand mode', () => {
    const onServerReady = vi.fn();
    const { calls, children, signals } = createHarness({ onDemand: true, onServerReady });
    const [server] = children;
    server.emit('message', SERVER_READY_MESSAGE);
    server.emit('message', SERVER_READY_MESSAGE);
    expect(calls).toHaveLength(1);
    expect(onServerReady).toHaveBeenCalledOnce();
    server.exit(0);
    expect(signals.exitCode).toBe(0);
  });

  it('treats a clean server exit without readiness as a startup failure', () => {
    const { calls, children, signals } = createHarness();
    children[0]?.exit(0);

    expect(calls).toHaveLength(1);
    expect(signals.exitCode).toBe(1);
  });

  it('stops the server when the worker exits unsuccessfully', () => {
    const { children, signals } = createHarness();
    children[0]?.emit('message', SERVER_READY_MESSAGE);
    const [server, worker] = children;
    worker?.exit(1);

    expect(server?.messages).toEqual([{ type: 'listening-shutdown', protocol: 1 }]);
    expect(signals.exitCode).toBe(1);
  });

  it('cancels the existing group on SIGINT and does not start a worker', () => {
    const { calls, children, signals } = createHarness();
    signals.emit('SIGINT');
    children[0]?.emit('message', SERVER_READY_MESSAGE);

    expect(calls).toHaveLength(1);
    expect(children[0]?.messages).toEqual([{ type: 'listening-shutdown', protocol: 1 }]);
    expect(signals.exitCode).toBe(0);
  });

  it('cancels both children once on SIGTERM after readiness', () => {
    const { children, signals } = createHarness();
    children[0]?.emit('message', SERVER_READY_MESSAGE);
    signals.emit('SIGTERM');
    signals.emit('SIGINT');

    expect(children.map((child) => child.messages)).toEqual([
      [{ type: 'listening-shutdown', protocol: 1 }],
      [{ type: 'listening-shutdown', protocol: 1 }],
    ]);
    expect(signals.exitCode).toBe(0);
  });

  it('force-kills children if graceful IPC shutdown exceeds the deadline', () => {
    vi.useFakeTimers();
    const { children, signals } = createHarness();
    children[0]?.emit('message', SERVER_READY_MESSAGE);
    signals.emit('SIGTERM');

    vi.advanceTimersByTime(10_000);

    expect(children.map((child) => child.kills)).toEqual([['SIGKILL'], ['SIGKILL']]);
  });

  it('clears the hard-stop timer after both children exit cleanly', () => {
    vi.useFakeTimers();
    const { children, signals } = createHarness();
    children[0]?.emit('message', SERVER_READY_MESSAGE);
    signals.emit('SIGTERM');
    children[0]?.exit(0);
    children[1]?.exit(0);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops the server and reports a worker spawn exception', () => {
    const { children, errors, signals } = createHarness({ throwOnSpawn: 1 });
    children[0]?.emit('message', SERVER_READY_MESSAGE);

    expect(children).toHaveLength(1);
    expect(children[0]?.messages).toEqual([{ type: 'listening-shutdown', protocol: 1 }]);
    expect(errors).toEqual([new Error('spawn failed')]);
    expect(signals.exitCode).toBe(1);
  });
});
