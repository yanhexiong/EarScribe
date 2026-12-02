import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { launchServices } from './service-launcher.mjs';
import { workerEnvironment } from './worker-environment.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

launchServices({
  root,
  serverEnv: process.env,
  workerEnv: workerEnvironment(process.env),
});
