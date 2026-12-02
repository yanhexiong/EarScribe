import { describe, expect, it } from 'vitest';
import { LocalJsonLineProcess } from './local-json-line-process.js';

function echoWorker() {
  return new LocalJsonLineProcess({
    command: process.execPath,
    args: [
      '-e',
      "require('node:readline').createInterface({input:process.stdin}).on('line', line => { const m=JSON.parse(line); setTimeout(() => process.stdout.write(JSON.stringify({id:m.id, value:m.value})+'\\n'), m.delay || 0); });",
    ],
    env: process.env,
    idleMs: 50,
    startError: 'worker start failed',
    stdinError: 'worker input failed',
    exitError: 'worker exited',
  });
}

function responseWorker(response: string) {
  return new LocalJsonLineProcess({
    command: process.execPath,
    args: [
      '-e',
      `process.stdin.once('data', () => process.stdout.write(${JSON.stringify(response + '\n')}));`,
    ],
    env: process.env,
    idleMs: 50,
    startError: 'worker start failed',
    stdinError: 'worker input failed',
    exitError: 'worker exited',
  });
}

describe('local JSON Lines process', () => {
  it('keeps response ids matched when concurrent worker responses arrive out of order', async () => {
    const worker = echoWorker();
    try {
      const [slow, fast] = await Promise.all([
        worker.request({
          id: 'slow',
          message: { id: 'slow', value: 1, delay: 25 },
          timeoutMs: 1000,
        }),
        worker.request({
          id: 'fast',
          message: { id: 'fast', value: 2, delay: 1 },
          timeoutMs: 1000,
        }),
      ]);
      expect(slow).toMatchObject({ id: 'slow', value: 1 });
      expect(fast).toMatchObject({ id: 'fast', value: 2 });
    } finally {
      worker.close();
    }
  });

  it('stops the process group and rejects every in-flight request on cancellation', async () => {
    const worker = echoWorker();
    const controller = new AbortController();
    const cancelled = worker.request({
      id: 'cancelled',
      message: { id: 'cancelled', value: 1, delay: 1000 },
      timeoutMs: 5000,
      signal: controller.signal,
    });
    const sibling = worker.request({
      id: 'sibling',
      message: { id: 'sibling', value: 2, delay: 1000 },
      timeoutMs: 5000,
    });
    controller.abort(new Error('cancelled by test'));
    await expect(cancelled).rejects.toThrow('cancelled by test');
    await expect(sibling).rejects.toThrow('cancelled by test');
  });

  it('restarts the worker after a request timeout', async () => {
    const worker = echoWorker();
    try {
      await expect(
        worker.request({
          id: 'timeout',
          message: { id: 'timeout', value: 1, delay: 100 },
          timeoutMs: 5,
        }),
      ).rejects.toThrow('本地推理超时');
      await expect(
        worker.request({
          id: 'again',
          message: { id: 'again', value: 3 },
          timeoutMs: 1000,
        }),
      ).resolves.toMatchObject({ id: 'again', value: 3 });
    } finally {
      worker.close();
    }
  });

  it.each(['{"id":7,"value":"bad id"}', '{"id":"bad-event","event":7}'])(
    'rejects malformed JSONL message metadata: %s',
    async (response) => {
      const worker = responseWorker(response);
      try {
        await expect(
          worker.request({
            id: 'metadata',
            message: { id: 'metadata' },
            timeoutMs: 1000,
          }),
        ).rejects.toThrow('worker exited');
      } finally {
        await worker.shutdown();
      }
    },
  );

  it('rejects with the original progress callback error', async () => {
    const worker = responseWorker('{"id":"progress","event":"progress"}');
    const progressError = new Error('progress consumer failed');
    try {
      const pending = worker.request({
        id: 'progress',
        message: { id: 'progress' },
        timeoutMs: 1000,
        onProgress: () => {
          throw progressError;
        },
      });
      await expect(pending).rejects.toBe(progressError);
    } finally {
      await worker.shutdown();
    }
  });

  it('ignores a late result received after process-group shutdown starts', async () => {
    if (process.platform === 'win32') return;
    const worker = new LocalJsonLineProcess({
      command: process.execPath,
      args: [
        '-e',
        `const { createInterface } = require('node:readline');
process.on('SIGTERM', () => {});
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  process.stdout.write(JSON.stringify({ id: request.id, event: 'progress' }) + '\\n');
  setTimeout(() => process.stdout.write(JSON.stringify({ id: request.id, value: 'late' }) + '\\n'), 30);
});`,
      ],
      env: process.env,
      idleMs: 50,
      startError: 'worker start failed',
      stdinError: 'worker input failed',
      exitError: 'worker exited',
    });
    const controller = new AbortController();
    const abortError = new Error('cancel before late result');
    const pending = worker.request({
      id: 'late-result',
      message: { id: 'late-result' },
      signal: controller.signal,
      timeoutMs: 2000,
      onProgress: () => controller.abort(abortError),
    });

    await expect(pending).rejects.toBe(abortError);
    await worker.shutdown();
  });

  it('waits for the child process group, including a grandchild that ignores SIGTERM', async () => {
    if (process.platform === 'win32') return;
    const worker = new LocalJsonLineProcess({
      command: process.execPath,
      args: [
        '-e',
        `const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout.once('data', () => process.stdout.write(JSON.stringify({ id: request.id, event: 'progress', childPid: child.pid, groupPid: process.pid }) + '\\n'));
  setInterval(() => {}, 1000);
});`,
      ],
      env: process.env,
      idleMs: 100,
      startError: 'worker start failed',
      stdinError: 'worker input failed',
      exitError: 'worker exited',
    });
    const controller = new AbortController();
    let grandchildPid: number | undefined;
    let groupPid: number | undefined;
    const started = performance.now();
    const pending = worker.request({
      id: 'group-cancel',
      message: { id: 'group-cancel' },
      signal: controller.signal,
      timeoutMs: 5000,
      onProgress: (message) => {
        grandchildPid = typeof message.childPid === 'number' ? message.childPid : undefined;
        groupPid = typeof message.groupPid === 'number' ? message.groupPid : undefined;
        controller.abort(new Error('cancelled group'));
      },
    });

    await expect(pending).rejects.toThrow('cancelled group');
    expect(performance.now() - started).toBeGreaterThanOrEqual(400);
    expect(grandchildPid).toBeDefined();
    expect(groupPid).toBeDefined();
    expect(() => process.kill(grandchildPid!, 0)).toThrow();
    expect(() => process.kill(-groupPid!, 0)).toThrow();
    await worker.shutdown();
  });
});
