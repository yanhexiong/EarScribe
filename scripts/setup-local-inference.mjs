import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn(
  process.execPath,
  ['--import', 'tsx', resolve(root, 'scripts/setup-local-inference.ts'), ...process.argv.slice(2)],
  { cwd: root, env: process.env, stdio: 'inherit' },
);

child.once('error', (error) => {
  console.error(`无法启动本地运行环境安装器：${error.message}`);
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
