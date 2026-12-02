import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { terminateWindowsProcessTree } from '@listening/platform';
import { createRuntimeForTest } from '../../../tests/helpers/derived-data.js';

interface Ready {
  type: string;
  protocol: number;
  host: string;
  port: number;
}

async function withServer(
  run: (context: {
    child: ReturnType<typeof startServer>;
    exited: Promise<number | null>;
    ready: Promise<Ready>;
    dir: string;
    workerPids(): Promise<number[]>;
  }) => Promise<void>,
  prepare?: (dir: string) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'listening-control-'));
  const pidFile = join(dir, 'worker-pids');
  const workerPath = join(dir, 'worker.mjs');
  await writeFile(
    workerPath,
    `import {appendFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(pidFile)}, process.pid + '\\n');
await import(${JSON.stringify(pathToFileURL(resolve('apps/worker/src/main.ts')).href)});`,
  );
  await prepare?.(dir);
  const child = startServer(dir, workerPath);
  const exited = new Promise<number | null>((resolveExit, reject) => {
    child.once('close', resolveExit);
    child.once('error', reject);
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const lines = createInterface({ input: child.stdout });
  const ready = new Promise<Ready>((resolveReady, reject) => {
    lines.on('line', (line) => {
      if (!line.startsWith('{')) return;
      const message = JSON.parse(line) as Ready;
      if (message.type === 'listening-server-ready') resolveReady(message);
    });
    void exited.then(
      (code) => reject(new Error(`Server exited before readiness (${code}): ${stderr}`)),
      reject,
    );
  });
  void ready.catch(() => {});
  try {
    await run({
      child,
      exited,
      ready,
      dir,
      async workerPids() {
        const value = await readFile(pidFile, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return '';
          throw error;
        });
        return value.trim().split('\n').filter(Boolean).map(Number);
      },
    });
  } finally {
    let timeout: NodeJS.Timeout | undefined;
    child.stdin.end();
    try {
      await Promise.race([
        exited,
        new Promise<void>((resolveTimeout) => {
          timeout = setTimeout(async () => {
            if (child.pid && !(await terminateWindowsProcessTree(child.pid))) child.kill('SIGKILL');
            resolveTimeout();
          }, 3000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      await rm(dir, { recursive: true, force: true, maxRetries: 8 });
    }
  }
}

function startServer(dir: string, workerPath: string) {
  return spawn(process.execPath, ['apps/server/src/main.ts'], {
    env: {
      ...process.env,
      NODE_OPTIONS: '--import tsx',
      LISTENING_DATA_DIR: dir,
      LISTENING_CONTROL_STDIO: '1',
      LISTENING_CONTROL_WAIT_FOR_START: '1',
      LISTENING_HOST: '127.0.0.1',
      LISTENING_PORT: '0',
      LISTENING_WORKER_MODE: 'on-demand',
      LISTENING_WORKER_IDLE_MS: '650',
      LISTENING_WORKER_ENTRY: workerPath,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

function send(child: ReturnType<typeof startServer>, type: string) {
  child.stdin.write(JSON.stringify({ type, protocol: 1 }) + '\n');
}

function processExists(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

it('reports an ephemeral port and runs queued work in one worker that exits when idle', async () => {
  await withServer(
    async ({ child, exited, ready, workerPids }) => {
      send(child, 'listening-start');
      const { host, port, protocol } = await ready;
      expect({ host, protocol }).toEqual({ host: '127.0.0.1', protocol: 1 });
      expect(port).toBeGreaterThan(0);
      const base = `http://${host}:${port}/api/v1`;
      expect(await (await fetch(`${base}/health`)).json()).toMatchObject({
        data: { status: 'ok' },
      });
      expect(await workerPids()).toEqual([]);
      const queue = async () => {
        const response = await fetch(`${base}/backups`, { method: 'POST' });
        expect(response.status).toBe(202);
        return ((await response.json()) as { data: { jobId: string } }).data.jobId;
      };
      const ids = await Promise.all([queue(), queue(), queue()]);
      const poll = { timeout: 10_000, interval: 100 };
      await vi.waitFor(async () => {
        for (const id of ids) {
          expect(await (await fetch(`${base}/jobs/${id}?view=summary`)).json()).toMatchObject({
            data: { status: 'succeeded' },
          });
        }
      }, poll);
      const [pid] = await workerPids();
      expect(await workerPids()).toEqual([pid]);
      await vi.waitFor(() => expect(processExists(pid)).toBe(false), poll);

      await queue();
      await vi.waitFor(async () => expect(await workerPids()).toHaveLength(2), poll);
      const nextPid = (await workerPids())[1];
      send(child, 'listening-shutdown');
      expect(await exited).toBe(0);
      expect(processExists(nextPid)).toBe(false);
    },
    async (dir) => {
      const runtime = await createRuntimeForTest(dir);
      runtime.store.close();
    },
  );
}, 35_000);

it('closes a listening server when the control pipe reaches EOF', async () => {
  await withServer(async ({ child, exited, ready }) => {
    send(child, 'listening-start');
    await ready;
    child.stdin.end();
    expect(await exited).toBe(0);
  });
});

it('recovers an expired job lease on startup without a new submission', async () => {
  let jobId: string;
  await withServer(
    async ({ child, exited, ready, workerPids }) => {
      send(child, 'listening-start');
      const { host, port } = await ready;
      await vi.waitFor(
        async () => {
          const response = await fetch(`http://${host}:${port}/api/v1/jobs/${jobId}?view=summary`);
          expect(await response.json()).toMatchObject({
            data: { status: 'succeeded', attempts: 2 },
          });
        },
        { timeout: 10_000, interval: 100 },
      );
      expect(await workerPids()).toHaveLength(1);
      child.stdin.end();
      expect(await exited).toBe(0);
    },
    async (dir) => {
      const { jobs, store } = await createRuntimeForTest(dir);
      try {
        jobId = jobs.enqueue('backup', {}).id;
        const claimed = jobs.claim()!;
        jobs.update(
          jobId,
          { leaseUntil: new Date(Date.now() - 1000).toISOString() },
          claimed.runId,
        );
      } finally {
        store.close();
      }
    },
  );
});

it('responds to EOF before the Tauri host opens the startup gate', async () => {
  await withServer(async ({ child, exited, dir }) => {
    child.stdin.end();
    expect(await exited).toBe(0);
    await expect(readFile(join(dir, 'listening.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
