import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extensionsDirectory,
  extensionInstallerEnvironment,
  findExecutable,
  terminateWindowsProcessTree,
  venvPythonPath,
} from '../packages/platform/src/platform.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const environmentPath =
  process.env.LISTENING_DOCUMENT_ENV ?? join(extensionsDirectory(), 'pdf-export');
const pythonPath = venvPythonPath(environmentPath);
const toolExtensions = process.platform === 'win32' ? ['.exe'] : [''];
const uv = findExecutable('uv', [], { allowedExtensions: toolExtensions });
const python = uv ? null : findPython();
let child;
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void stopChild());

if (!uv && !python) {
  console.error('未找到 Python 3.10 以上版本或 uv，无法安装讲义导出依赖。');
  process.exitCode = 1;
} else {
  const run = (command, args) => execute(command, args);
  if (uv) await run(uv, ['venv', '--python', '3.11', '--allow-existing', environmentPath]);
  else await run(python, ['-m', 'venv', environmentPath]);
  if (!process.exitCode) {
    if (uv)
      await run(uv, [
        'pip',
        'install',
        '--python',
        pythonPath,
        'reportlab==4.4.9',
        'python-docx==1.2.0',
      ]);
    else await run(pythonPath, ['-m', 'pip', 'install', 'reportlab==4.4.9', 'python-docx==1.2.0']);
  }
  if (!process.exitCode) console.log(`讲义导出依赖已安装：${pythonPath}`);
}

function findPython() {
  for (const name of ['python3.13', 'python3.12', 'python3.11', 'python3', 'python']) {
    const candidate = findExecutable(name, [], { allowedExtensions: toolExtensions });
    if (!candidate) continue;
    const result = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const version = `${result.stdout ?? ''} ${result.stderr ?? ''}`.match(/Python\s+(\d+)\.(\d+)/u);
    if (
      version &&
      (Number(version[1]) > 3 || (Number(version[1]) === 3 && Number(version[2]) >= 10))
    )
      return candidate;
  }
  return null;
}

function execute(command, args) {
  return new Promise((resolveCommand) => {
    child = spawn(command, args, {
      stdio: 'inherit',
      env: extensionInstallerEnvironment(),
      windowsHide: true,
    });
    child.once('error', (error) => {
      console.error(`安装讲义导出依赖失败：${error.message}`);
      process.exitCode = 1;
      resolveCommand();
    });
    child.once('exit', (code) => {
      child = undefined;
      if (code !== 0) process.exitCode = code ?? 1;
      resolveCommand();
    });
  });
}

async function stopChild() {
  if (!child || child.exitCode !== null) return;
  const current = child;
  if (process.platform === 'win32' && current.pid) await terminateWindowsProcessTree(current.pid);
  current.kill('SIGTERM');
}
