import { spawn, type ChildProcess } from 'node:child_process';
import { delimiter, join, resolve } from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import {
  findExecutable,
  extensionInstallerEnvironment,
  localRuntimeDirectory,
  inferenceRuntimeDirectory,
  terminateWindowsProcessTree,
  toolSearchDirectories,
  venvPythonPath,
} from '@listening/platform';
import {
  componentRoot,
  managedComponentPath,
  projectRoot,
  publishComponent,
  redactProxyUserInfo,
  runtimeMarker,
} from '@listening/runtime';
import type { InferenceProfile } from '@listening/contracts';
import { installVulkanAddon } from './vulkan-install.js';

const requirementsPath = join(projectRoot(), 'scripts', 'requirements-local-inference.txt');
const acceleratedRequirements = join(
  projectRoot(),
  'scripts',
  'requirements-inference-accelerated.txt',
);
const commandTimeoutMs = 30 * 60_000;
const detailLimit = 8000;
const officialPythonIndex = 'https://pypi.org/simple';

export interface LocalRuntimeInstallProgress {
  (key: string, label: string, patch?: { detail?: string; status?: 'running' | 'completed' }): void;
}

interface CommandOutput {
  stdout: string;
  stderr: string;
}

export class LocalRuntimeInstallError extends Error {
  constructor(
    message: string,
    readonly technicalDetail?: string,
  ) {
    super(message);
    this.name = 'LocalRuntimeInstallError';
  }
}

export async function installLocalInferenceRuntime(input: {
  profile?: InferenceProfile;
  dataDir?: string;
  request?: typeof fetch;
  pythonBootstrapEnvironments?: NodeJS.ProcessEnv[];
  fallbackEnvironments?: NodeJS.ProcessEnv[];
  pythonIndex: string | null;
  environment?: NodeJS.ProcessEnv;
  signal: AbortSignal;
  progress: LocalRuntimeInstallProgress;
}): Promise<{ configured: true; profile?: InferenceProfile }> {
  const { signal, progress } = input;
  const baseEnvironment = extensionInstallerEnvironment(input.environment);
  const packageEnvironments = [
    baseEnvironment,
    ...(input.fallbackEnvironments ?? []).map(extensionInstallerEnvironment),
  ];
  signal.throwIfAborted();
  const profile = input.profile ?? 'cpu';
  const managed = input.dataDir && input.profile;
  const root = input.dataDir && managed ? await componentRoot(input.dataDir) : undefined;
  const target =
    input.dataDir && root
      ? await managedComponentPath(input.dataDir, inferenceRuntimeDirectory(profile))
      : undefined;
  const stage = root ? await mkdtemp(join(root, '.' + profile + '-install-')) : undefined;
  const uv = findUv();
  const configuredPython = !managed
    ? process.env.LISTENING_OCR_PYTHON?.trim() || undefined
    : undefined;
  const environmentPath = stage ?? localRuntimeDirectory(false);
  const pythonPath = configuredPython ?? venvPythonPath(environmentPath);

  progress('venv', '创建运行环境', { status: 'running' });
  try {
    const systemPython = configuredPython || uv ? null : await findCompatiblePython(signal);
    if (!uv && !configuredPython && !systemPython)
      throw new LocalRuntimeInstallError(
        '未找到 Python 3.10 以上版本或 uv，无法安装本地运行环境。',
      );
    if (configuredPython) {
      await assertPythonVersion(pythonPath, signal);
      progress('venv', '创建运行环境', {
        status: 'completed',
        detail: '使用已配置的本地 Python 解释器。',
      });
    } else if (uv) {
      await installWithNetworkFallback(
        uv,
        ['venv', '--python', '3.11', '--allow-existing', environmentPath],
        signal,
        input.pythonBootstrapEnvironments?.length
          ? input.pythonBootstrapEnvironments.map(extensionInstallerEnvironment)
          : packageEnvironments,
      );
      progress('venv', '创建运行环境', { status: 'completed' });
    } else if (systemPython) {
      await runInstallCommand(
        systemPython,
        ['-m', 'venv', environmentPath],
        signal,
        baseEnvironment,
      );
      progress('venv', '创建运行环境', { status: 'completed' });
    }

    progress('install', '安装依赖', { status: 'running' });
    const environment = withToolPath(baseEnvironment);
    for (const args of inferencePackageArguments(profile, environmentPath)) {
      const commandArgs = uv
        ? ['pip', 'install', '--python', pythonPath, ...args]
        : ['-m', 'pip', 'install', ...args];
      commandArgs.push(
        uv ? '--default-index' : '--index-url',
        input.pythonIndex ?? officialPythonIndex,
      );
      await installWithNetworkFallback(uv ?? pythonPath, commandArgs, signal, packageEnvironments);
    }
    if (stage && profile === 'directml' && input.request) {
      progress('vulkan-addon', '安装 Vulkan 语音运行库', { status: 'running' });
      await installVulkanAddon(stage, input.request, signal);
      progress('vulkan-addon', '安装 Vulkan 语音运行库', { status: 'completed' });
    }
    progress('install', '安装依赖', { status: 'completed' });

    progress('verify', '检查本地识别环境', { status: 'running' });
    await runInstallCommand(
      pythonPath,
      [
        '-c',
        managed ? runtimeVerification(profile) : "import faster_whisper, rapidocr; print('ready')",
      ],
      signal,
      environment,
    );
    progress('verify', '检查本地识别环境', {
      status: 'completed',
      detail: '语音转写与画面字幕识别依赖均可导入。',
    });
    if (stage && root && target) {
      signal.throwIfAborted();
      await writeFile(join(stage, runtimeMarker), profile + '\n', { mode: 0o600 });
      await mkdir(join(root, 'runtimes'), { recursive: true });
      await publishComponent(root, stage, target);
    }
    return { configured: true, ...(managed ? { profile } : {}) };
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    if (error instanceof LocalRuntimeInstallError) throw error;
    const detail =
      error instanceof InstallCommandFailure
        ? sanitizeTechnicalDetail(error.technicalDetail)
        : undefined;
    throw new LocalRuntimeInstallError(mapInstallError(detail), detail);
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
  }
}

export function inferencePackageArguments(profile: InferenceProfile, slot: string): string[][] {
  if (profile === 'cpu') return [['-r', requirementsPath]];
  const packages = {
    openvino: [
      'onnxruntime-openvino==1.24.1',
      'openvino==2026.5.0',
      'openvino-genai==2026.5.0.0',
      'openvino-tokenizers==2026.5.0.0',
    ],
    directml: ['onnxruntime-directml==1.24.4'],
    cuda: [
      'onnxruntime-gpu==1.24.4',
      'nvidia-cublas-cu12',
      'nvidia-cudnn-cu12',
      'nvidia-cuda-runtime-cu12',
    ],
  }[profile];
  const args = [
    ['-r', acceleratedRequirements, ...packages],
    ['--no-deps', 'faster-whisper==1.2.1'],
  ];
  args.push(['--no-deps', '--target', join(slot, 'ctc-quantizer'), 'onnxruntime==1.31.0']);
  if (profile === 'openvino') {
    // ORT and GenAI load different native ABIs in separate child processes.
    args.push(['--no-deps', '--target', join(slot, 'ort-openvino'), 'openvino==2025.4.1']);
  }
  return args;
}

function runtimeVerification(profile: InferenceProfile) {
  const provider = {
    cpu: 'CPUExecutionProvider',
    directml: 'DmlExecutionProvider',
    openvino: 'OpenVINOExecutionProvider',
    cuda: 'CUDAExecutionProvider',
  }[profile];
  return [
    'import importlib.util, onnxruntime, faster_whisper, rapidocr, soundfile, numba, onnx, ml_dtypes',
    ...(profile === 'openvino' ? ['import openvino, openvino_genai, openvino_tokenizers'] : []),
    "assert all(importlib.util.find_spec(name) is None for name in ('torch', 'torchaudio', 'torchvision'))",
    'assert ' + JSON.stringify(provider) + ' in onnxruntime.get_available_providers()',
    "print('ready')",
  ].join('; ');
}

class InstallCommandFailure extends Error {
  constructor(
    message: string,
    readonly technicalDetail: string,
  ) {
    super(message);
  }
}

async function installWithNetworkFallback(
  executable: string,
  args: string[],
  signal: AbortSignal,
  environments: NodeJS.ProcessEnv[],
): Promise<void> {
  for (const [index, environment] of environments.entries()) {
    try {
      await runInstallCommand(executable, args, signal, withToolPath(environment));
      return;
    } catch (error) {
      if (
        !(error instanceof InstallCommandFailure) ||
        index + 1 === environments.length ||
        !/could not resolve|temporary failure|connection|timed out|failed to download|failed to fetch|request failed|unexpected eof|retrying|proxy error/iu.test(
          error.technicalDetail,
        )
      )
        throw error;
    }
  }
}

function findUv(): string | null {
  return findExecutable('uv', [], {
    env: withToolPath(process.env),
    allowedExtensions: process.platform === 'win32' ? ['.exe'] : [''],
  });
}

async function findCompatiblePython(signal: AbortSignal): Promise<string | null> {
  for (const name of ['python3.13', 'python3.12', 'python3.11', 'python3', 'python']) {
    const candidate = findExecutable(name, [], {
      env: withToolPath(process.env),
      allowedExtensions: process.platform === 'win32' ? ['.exe'] : [''],
    });
    if (!candidate) continue;
    try {
      await assertPythonVersion(candidate, signal);
      return candidate;
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  return null;
}

async function assertPythonVersion(python: string, signal: AbortSignal): Promise<void> {
  const result = await runInstallCommand(python, ['--version'], signal, withToolPath(process.env));
  const version = `${result.stdout} ${result.stderr}`.match(/Python\s+(\d+)\.(\d+)/u);
  if (!version || Number(version[1]) < 3 || (Number(version[1]) === 3 && Number(version[2]) < 10))
    throw new Error('Python version is below 3.10');
}

function withToolPath(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const current = environment.PATH ?? '';
  const directories = toolSearchDirectories({ env: environment });
  const existing = new Set(current.split(delimiter));
  const additions = directories.filter((directory) => !existing.has(directory));
  return { ...environment, PATH: [current, ...additions].filter(Boolean).join(delimiter) };
}

function mapInstallError(detail = ''): string {
  const output = detail.toLowerCase();
  if (/no space left|enospc|disk quota/u.test(output))
    return '磁盘空间不足，清理空间后可重新安装。';
  if (
    /could not resolve|name or service not known|connection refused|network is unreachable|timed out|connection reset|failed to connect|temporary failure in name resolution/u.test(
      output,
    )
  )
    return '无法连接软件包源，请检查网络或更换软件包源。';
  if (
    /failed building wheel|build wheel|subprocess-exited-with-error|gcc:|g\+\+:|cl\.exe/u.test(
      output,
    )
  )
    return '本地依赖构建失败，请检查系统编译工具后重试。';
  if (/requires-python|requires a different python|unsupported python version/u.test(output))
    return '本地依赖需要 Python 3.11 或以上版本，请升级本地 Python 后重试。';
  return '本地运行环境安装失败，请检查依赖和软件包源后重试。';
}

function sanitizeTechnicalDetail(detail: string): string {
  return redactProxyUserInfo(detail).slice(-detailLimit);
}

export async function runInstallCommand(
  command: string,
  args: string[],
  signal: AbortSignal,
  environment: NodeJS.ProcessEnv,
): Promise<CommandOutput> {
  signal.throwIfAborted();
  const child = spawn(command, args, {
    env: { ...environment, UV_NO_PROGRESS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  return await new Promise((resolveOutput, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let stopping = false;
    const timer = setTimeout(
      () => stop(new Error('local runtime install command timed out')),
      commandTimeoutMs,
    );
    const appendTail = (current: string, chunk: Buffer) =>
      (current + chunk.toString()).slice(-detailLimit);
    const finish = (error?: Error, output?: CommandOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolveOutput(output!);
    };
    const abort = () =>
      void stop(signal.reason instanceof Error ? signal.reason : new Error('安装已取消'));
    const stop = (reason: Error) => {
      if (stopping || settled) return;
      stopping = true;
      void terminateProcessTree(child).then(() => finish(reason));
    };
    child.stdout.on('data', (chunk: Buffer) => (stdout = appendTail(stdout, chunk)));
    child.stderr.on('data', (chunk: Buffer) => (stderr = appendTail(stderr, chunk)));
    child.once('error', (error) => {
      if (!stopping)
        finish(
          new InstallCommandFailure(
            error.message,
            `${stderr}\n${error.message}`.slice(-detailLimit),
          ),
        );
    });
    child.once('close', (code, exitSignal) => {
      if (settled || stopping) return;
      if (code === 0) finish(undefined, { stdout, stderr });
      else {
        const technical = `${stderr}\n${stdout}`.trim().slice(-detailLimit);
        finish(
          new InstallCommandFailure(
            `installer exited ${code ?? exitSignal ?? 'unknown'}`,
            technical || `Process exited ${code ?? exitSignal ?? 'unknown'}`,
          ),
        );
      }
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (process.platform !== 'win32' && child.pid) {
    signalGroup(child.pid, 'SIGTERM');
    if (await waitForGroup(child.pid, 500)) return;
    signalGroup(child.pid, 'SIGKILL');
    await waitForGroup(child.pid, 1000);
    return;
  }
  if (child.pid) await terminateWindowsProcessTree(child.pid);
  child.kill('SIGTERM');
  await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {}
}

async function waitForGroup(pid: number, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH')
        return true;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  try {
    process.kill(-pid, 0);
    return false;
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH';
  }
}
