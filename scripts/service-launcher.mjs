import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { terminateWindowsProcessTree } from '../packages/platform/src/platform.ts';

export const SERVER_READY_MESSAGE = Object.freeze({ type: 'listening-server-ready', protocol: 1 });

/** The server can own its worker or hand it off to this launcher after readiness. */
export function launchServices({
  root,
  serverEnv = process.env,
  workerEnv = process.env,
  spawnProcess = spawn,
  signalSource = process,
  onError = (error) => console.error(error instanceof Error ? error.message : String(error)),
  onServerReady,
}) {
  const children = new Map();
  let stopping = false;
  let serverReady = false;
  let forceStopTimer;

  const removeSignalHandlers = () => {
    signalSource.removeListener('SIGINT', onSigint);
    signalSource.removeListener('SIGTERM', onSigterm);
  };

  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    removeSignalHandlers();
    signalSource.exitCode = code;
    for (const child of children.keys()) {
      if (child.exitCode != null || child.signalCode != null) continue;
      if (child.connected && typeof child.send === 'function') {
        child.send({ type: 'listening-shutdown', protocol: 1 }, (error) => {
          if (error) child.kill('SIGTERM');
        });
      } else {
        child.kill('SIGTERM');
      }
    }
    if (children.size === 0) {
      clearTimeout(forceStopTimer);
      return;
    }
    forceStopTimer = setTimeout(() => {
      for (const child of children.keys()) {
        if (child.exitCode == null && child.signalCode == null) forceStop(child);
      }
    }, 10000);
    forceStopTimer.unref?.();
  };

  const fail = (error) => {
    onError(error);
    stop(1);
  };

  const observe = (child, role) => {
    children.set(child, role);
    child.on('error', fail);
    child.on('exit', (code) => {
      children.delete(child);
      if (stopping && children.size === 0) {
        clearTimeout(forceStopTimer);
        forceStopTimer = undefined;
      }
      if (stopping) return;
      const failedBeforeReady = role === 'server' && !serverReady && code === 0;
      stop(failedBeforeReady ? 1 : (code ?? 1));
    });
  };

  const startWorker = () => {
    if (stopping || serverEnv.LISTENING_WORKER_MODE === 'on-demand') return;
    try {
      const worker = spawnProcess(process.execPath, [resolve(root, 'dist/worker.js')], {
        cwd: root,
        env: workerEnv,
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      });
      observe(worker, 'worker');
    } catch (error) {
      fail(error);
    }
  };

  const onSigint = () => stop(0);
  const onSigterm = () => stop(0);
  signalSource.on('SIGINT', onSigint);
  signalSource.on('SIGTERM', onSigterm);

  try {
    const server = spawnProcess(process.execPath, [resolve(root, 'dist/server.js')], {
      cwd: root,
      env: serverEnv,
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    observe(server, 'server');
    server.on('message', (message) => {
      if (stopping || serverReady) return;
      if (!isServerReadyMessage(message)) return;
      serverReady = true;
      try {
        onServerReady?.(message);
        startWorker();
      } catch (error) {
        fail(error);
      }
    });
  } catch (error) {
    fail(error);
  }

  return { stop };
}

function forceStop(child) {
  if (process.platform === 'win32' && child.pid) {
    void terminateWindowsProcessTree(child.pid).then((terminated) => {
      if (!terminated) child.kill('SIGKILL');
    });
    return;
  }
  child.kill('SIGKILL');
}

function isServerReadyMessage(message) {
  return (
    typeof message === 'object' &&
    message !== null &&
    message.type === SERVER_READY_MESSAGE.type &&
    message.protocol === SERVER_READY_MESSAGE.protocol
  );
}
