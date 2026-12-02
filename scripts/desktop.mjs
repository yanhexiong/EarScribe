import { runPnpm } from './run-pnpm.mjs';

const [mode, ...args] = process.argv.slice(2);
if (!['build', 'dev', 'portable'].includes(mode))
  throw new Error('Use desktop build, portable or dev.');
runPnpm(['run', 'build']);
runPnpm(['--filter', '@listening/desktop', mode, ...args]);
