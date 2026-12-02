import { watchProcessControl } from '@listening/runtime';
import { buildServer } from './server.js';
import { readServerAccessConfiguration } from './server-access.js';
import { configureWorkerSupervisor } from './worker-supervisor.js';
import { applyDesktopSetup, readDesktopSetup } from './desktop-setup.js';

const stdio = process.env.LISTENING_CONTROL_STDIO === '1';
let openStartGate!: () => void;
const startGate = new Promise<void>((resolveStart) => {
  openStartGate = resolveStart;
});
let stopRequested = false;
let close: (() => Promise<void>) | undefined;
let shutdown: Promise<void> | undefined;
const stop = () => {
  stopRequested = true;
  openStartGate();
  if (close)
    shutdown ??= close()
      .catch((error) => {
        console.error('EarScribe shutdown:', error);
        process.exitCode = 1;
      })
      .finally(dispose);
};
const dispose = watchProcessControl(stop, { stdio, start: openStartGate });

try {
  // The native host opens this gate only after assigning our process to its Windows Job Object.
  if (stdio && process.env.LISTENING_CONTROL_WAIT_FOR_START === '1') await startGate;
  if (!stopRequested) {
    const access = readServerAccessConfiguration();
    const desktop = readDesktopSetup(stdio && process.env.LISTENING_CONTROL_WAIT_FOR_START === '1');
    delete process.env.LISTENING_DESKTOP_INITIAL_ACTION;
    const { server, runtime } = await buildServer({ access, ...desktop });
    if (desktop.setup) await applyDesktopSetup(runtime, desktop.setup);
    const port = Number(process.env.LISTENING_PORT ?? 4317);
    const supervisor = configureWorkerSupervisor(runtime);
    if (supervisor) {
      let unsubscribe: (() => void) | undefined;
      server.addHook('preClose', async () => {
        unsubscribe?.();
        await supervisor.stop();
      });
      server.addHook('onListen', async () => {
        if (stopRequested) return;
        unsubscribe = runtime.jobs.onQueued(() => supervisor.ensureRunning());
        supervisor.ensureRunning();
      });
    }
    try {
      if (!stopRequested) await server.listen({ host: access.host, port });
    } finally {
      close = () => server.close();
    }

    if (!stopRequested) {
      const address = server.server.address();
      const host = typeof address === 'object' && address ? address.address : access.host;
      const actualPort = typeof address === 'object' && address ? address.port : port;
      const ready = { type: 'listening-server-ready', protocol: 1, host, port: actualPort };
      if (stdio) console.log(JSON.stringify(ready));
      else console.log(`EarScribe is ready at http://${host}:${actualPort}`);
      if (process.send && process.connected) process.send(ready, (error) => error && stop());
    }
  }
  if (stopRequested) {
    stop();
    if (!close) dispose();
    await shutdown;
  }
} catch (error) {
  stop();
  if (!close) dispose();
  await shutdown;
  if (!stdio) throw error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  console.log(
    JSON.stringify({
      type: 'listening-server-error',
      protocol: 1,
      code: typeof code === 'string' && /^[A-Z0-9_]{1,48}$/.test(code) ? code : 'STARTUP_FAILED',
    }),
  );
  process.exitCode = 1;
}
