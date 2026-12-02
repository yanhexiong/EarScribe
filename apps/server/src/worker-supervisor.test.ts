import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkerSupervisor } from './worker-supervisor.js';

class Worker extends EventEmitter {
  connected = true;
  send = vi.fn();
}

function harness() {
  const nextRunAt = vi.fn<() => number | undefined>(() => undefined);
  const children: Worker[] = [];
  const spawnWorker = vi.fn(() => {
    const child = new Worker();
    children.push(child);
    return child as unknown as ChildProcess;
  });
  const forceStop = vi.fn((child: ChildProcess) => child.emit('exit', null, 'SIGKILL'));
  const supervisor = new WorkerSupervisor({
    nextRunAt,
    spawnWorker,
    onError: vi.fn(),
    forceStop: (child) => {
      forceStop(child);
    },
    shutdownTimeoutMs: 500,
  });
  return { children, nextRunAt, spawnWorker, forceStop, supervisor };
}

afterEach(() => vi.useRealTimers());

it('leaves an empty queue without a worker and coalesces concurrent wakeups', () => {
  const { supervisor, spawnWorker, nextRunAt } = harness();
  supervisor.ensureRunning();
  expect(spawnWorker).not.toHaveBeenCalled();
  nextRunAt.mockReturnValue(Date.now());
  for (let index = 0; index < 7; index++) supervisor.ensureRunning();
  expect(spawnWorker).toHaveBeenCalledOnce();
});

it('checks the persisted queue when an idle worker exits during a submission', () => {
  const { supervisor, spawnWorker, nextRunAt, children } = harness();
  nextRunAt.mockReturnValue(Date.now());
  supervisor.ensureRunning();
  supervisor.ensureRunning();
  expect(spawnWorker).toHaveBeenCalledOnce();
  children[0].emit('exit', 0, null);
  expect(spawnWorker).toHaveBeenCalledTimes(2);
  nextRunAt.mockReturnValue(undefined);
  children[1].emit('exit', 0, null);
  expect(spawnWorker).toHaveBeenCalledTimes(2);
});

it('schedules future retries and unexpired leases without starting an idle worker early', () => {
  vi.useFakeTimers();
  const { supervisor, nextRunAt, spawnWorker } = harness();
  nextRunAt.mockReturnValue(Date.now() + 1000);
  supervisor.ensureRunning();
  vi.advanceTimersByTime(999);
  expect(spawnWorker).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(spawnWorker).toHaveBeenCalledOnce();
});

it('sends graceful shutdown, waits for exit, and does not relaunch', async () => {
  const { supervisor, spawnWorker, nextRunAt, children, forceStop } = harness();
  nextRunAt.mockReturnValue(Date.now());
  supervisor.ensureRunning();
  const closed = supervisor.stop();
  expect(children[0].send).toHaveBeenCalledWith(
    { type: 'listening-shutdown', protocol: 1 },
    expect.any(Function),
  );
  children[0].emit('exit', 0, null);
  await closed;
  expect(forceStop).not.toHaveBeenCalled();
  expect(spawnWorker).toHaveBeenCalledOnce();
});

it('forces process tree termination after the shutdown deadline', async () => {
  vi.useFakeTimers();
  const { supervisor, nextRunAt, children, forceStop } = harness();
  nextRunAt.mockReturnValue(Date.now());
  supervisor.ensureRunning();
  const closed = supervisor.stop();
  await vi.advanceTimersByTimeAsync(500);
  await closed;
  expect(forceStop).toHaveBeenCalledWith(children[0]);
});
