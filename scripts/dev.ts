import { terminateWindowsProcessTree } from '@listening/platform';
import { spawnPnpm } from './run-pnpm.mjs';
import { workerEnvironment } from './worker-environment.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cmds = [
  ['exec', 'tsx', 'watch', 'apps/server/src/main.ts'],
  ['exec', 'tsx', 'watch', 'apps/worker/src/main.ts'],
  ['exec', 'vite', '--config', 'apps/web/vite.config.ts', '--host', '127.0.0.1'],
];
const children = cmds.map((args) =>
  spawnPnpm(args, {
    cwd: root,
    env: args.includes('apps/worker/src/main.ts') ? workerEnvironment(process.env) : process.env,
    stdio: 'inherit',
  }),
);
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    void terminateWindowsProcessTree(child.pid).then((terminated) => {
      if (!terminated && child.exitCode === null && child.signalCode === null)
        child.kill('SIGTERM');
    });
  }
}
for (const child of children) {
  child.on('error', (error) => {
    console.error(error.message);
    stop(1);
  });
  child.on('exit', (code) => {
    if (!stopping) stop(code ?? 1);
  });
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
