import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { installLocalInferenceRuntime, LocalRuntimeInstallError } from './local-runtime-install.js';

let directory: string;
// These installer fixtures are POSIX shell programs; the install implementation is covered on
// Windows by the native CI job while platform-independent path/tool resolution has unit tests.
const itPosixFixture = it.skipIf(process.platform === 'win32');
afterEach(async () => {
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function createUvFixture(mode: 'success' | 'network-failure' | 'long-install') {
  directory = await mkdtemp(join(tmpdir(), 'local-runtime-install-'));
  const bin = join(directory, 'bin');
  await mkdir(bin, { recursive: true });
  const log = join(directory, 'commands.log');
  const childPid = join(directory, 'child.pid');
  const uv = join(bin, 'uv');
  const body = `#!/bin/sh
printf '%s\\n' "$*" >> "$LOCAL_INSTALL_TEST_LOG"
if [ "$1" = "venv" ]; then
  /bin/mkdir -p "$5/bin"
  /bin/cat > "$5/bin/python" <<'PYTHON'
#!/bin/sh
printf '%s\\n' "$*" >> "$LOCAL_INSTALL_TEST_LOG"
if [ "$1" = "--version" ]; then
  printf 'Python 3.11.4\\n'
else
  printf ready
fi
PYTHON
  /bin/chmod +x "$5/bin/python"
elif [ "$1" = "pip" ] && [ "$2" = "install" ]; then
  if [ "$LOCAL_INSTALL_TEST_MODE" = "network-failure" ]; then
    /usr/bin/printf "Could not resolve host package-index.invalid\\n" >&2; exit 1
  elif [ "$LOCAL_INSTALL_TEST_MODE" = "long-install" ]; then
    /bin/sleep 30 & echo $! > "${childPid}"; wait
  fi
fi
exit 0
`;
  await writeFile(uv, body, { mode: 0o700 });
  vi.stubEnv('PATH', bin);
  vi.stubEnv('LOCAL_INSTALL_TEST_LOG', log);
  vi.stubEnv('LOCAL_INSTALL_TEST_MODE', mode);
  vi.stubEnv('LISTENING_LOCAL_INFERENCE_ENV', join(directory, 'environment'));
  vi.stubEnv('LISTENING_OCR_PYTHON', '');
  return { log, childPid };
}

async function createPythonFixture() {
  directory = await mkdtemp(join(tmpdir(), 'local-runtime-python-'));
  const bin = join(directory, 'bin');
  await mkdir(bin, { recursive: true });
  const log = join(directory, 'commands.log');
  const python = join(bin, 'python3');
  await writeFile(
    python,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$LOCAL_INSTALL_TEST_LOG"
if [ "$1" = "--version" ]; then
  printf 'Python 3.11.4\\n'
elif [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
  /bin/mkdir -p "$3/bin"
  /bin/cat > "$3/bin/python" <<'PYTHON'
#!/bin/sh
printf '%s\\n' "$*" >> "$LOCAL_INSTALL_TEST_LOG"
printf ready
PYTHON
  /bin/chmod +x "$3/bin/python"
fi
`,
    { mode: 0o700 },
  );
  vi.stubEnv('HOME', directory);
  vi.stubEnv('PATH', bin);
  vi.stubEnv('LOCAL_INSTALL_TEST_LOG', log);
  vi.stubEnv('LISTENING_LOCAL_INFERENCE_ENV', join(directory, 'environment'));
  vi.stubEnv('LISTENING_OCR_PYTHON', '');
  return { log };
}

itPosixFixture(
  'creates one shared environment, uses the saved Python index, and reports measured stages',
  async () => {
    const { log } = await createUvFixture('success');
    const steps: Array<{ key: string; status: string | undefined }> = [];
    await expect(
      installLocalInferenceRuntime({
        pythonIndex: 'https://mirror.invalid/simple',
        signal: new AbortController().signal,
        progress: (key, _label, patch) => steps.push({ key, status: patch?.status }),
      }),
    ).resolves.toEqual({ configured: true });
    const commands = await readFile(log, 'utf8');
    expect(commands).toContain('venv --python 3.11 --allow-existing');
    expect(commands).toContain('--default-index https://mirror.invalid/simple');
    expect(commands).toContain('faster_whisper, rapidocr');
    expect(steps).toEqual([
      { key: 'venv', status: 'running' },
      { key: 'venv', status: 'completed' },
      { key: 'install', status: 'running' },
      { key: 'install', status: 'completed' },
      { key: 'verify', status: 'running' },
      { key: 'verify', status: 'completed' },
    ]);
  },
);

itPosixFixture(
  'maps package-source failures to an actionable Chinese headline and keeps stderr technical',
  async () => {
    await createUvFixture('network-failure');
    const error = await installLocalInferenceRuntime({
      pythonIndex: null,
      signal: new AbortController().signal,
      progress: () => undefined,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LocalRuntimeInstallError);
    expect(error).toMatchObject({
      message: '无法连接软件包源，请检查网络或更换软件包源。',
      technicalDetail: expect.stringContaining('Could not resolve host'),
    });
  },
);

itPosixFixture('falls back to Python venv and pip when uv is unavailable', async () => {
  const { log } = await createPythonFixture();
  await expect(
    installLocalInferenceRuntime({
      pythonIndex: 'http://mirror.invalid/simple',
      signal: new AbortController().signal,
      progress: () => undefined,
    }),
  ).resolves.toEqual({ configured: true });
  const commands = await readFile(log, 'utf8');
  expect(commands).toContain('-m venv ');
  expect(commands).toContain('-m pip install -r ');
  expect(commands).toContain('--index-url http://mirror.invalid/simple');
  expect(commands).toContain("-c import faster_whisper, rapidocr; print('ready')");
});

itPosixFixture(
  'reports the requested missing-Python message when uv and compatible Python are unavailable',
  async () => {
    directory = await mkdtemp(join(tmpdir(), 'local-runtime-no-tools-'));
    const emptyPath = join(directory, 'empty-bin');
    await mkdir(emptyPath, { recursive: true });
    vi.stubEnv('HOME', directory);
    vi.stubEnv('PATH', emptyPath);
    vi.stubEnv('LISTENING_LOCAL_INFERENCE_ENV', join(directory, 'environment'));
    vi.stubEnv('LISTENING_OCR_PYTHON', '');
    await expect(
      installLocalInferenceRuntime({
        pythonIndex: null,
        signal: new AbortController().signal,
        progress: () => undefined,
      }),
    ).rejects.toThrow('未找到 Python 3.10 以上版本或 uv，无法安装本地运行环境。');
  },
);

itPosixFixture('terminates the installer process group on cancellation', async () => {
  const { childPid } = await createUvFixture('long-install');
  const controller = new AbortController();
  const operation = installLocalInferenceRuntime({
    pythonIndex: null,
    signal: controller.signal,
    progress: (key, _label, patch) => {
      if (key === 'install' && patch?.status === 'running')
        setTimeout(() => controller.abort(new Error('fixture cancelled')), 100);
    },
  });
  await expect(operation).rejects.toThrow('fixture cancelled');
  const pid = Number((await readFile(childPid, 'utf8')).trim());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(() => process.kill(pid, 0)).toThrow();
  vi.stubEnv('LOCAL_INSTALL_TEST_MODE', 'success');
  await expect(
    installLocalInferenceRuntime({
      pythonIndex: null,
      signal: new AbortController().signal,
      progress: () => undefined,
    }),
  ).resolves.toEqual({ configured: true });
});
import { inferencePackageArguments } from './local-runtime-install.js';

it('requests one primary ONNX runtime per profile and never requests PyTorch packages', () => {
  const expected = {
    openvino: 'onnxruntime-openvino',
    directml: 'onnxruntime-directml',
    cuda: 'onnxruntime-gpu',
  } as const;
  for (const [device, provider] of Object.entries(expected)) {
    const [core, whisper, quantizer] = inferencePackageArguments(
      device as keyof typeof expected,
      'fixture-slot',
    );
    expect(core?.filter((argument) => argument.startsWith('onnxruntime'))).toEqual([
      expect.stringMatching('^' + provider),
    ]);
    expect(whisper).toEqual(['--no-deps', 'faster-whisper==1.2.1']);
    expect(quantizer).toContain('--target');
    expect(core?.join(' ')).not.toMatch(/\b(?:torch|torchaudio|torchvision)\b/i);
  }
  expect(inferencePackageArguments('cuda', 'fixture-slot')[0]).toEqual(
    expect.arrayContaining(['onnxruntime-gpu==1.24.4', 'nvidia-cublas-cu12', 'nvidia-cudnn-cu12']),
  );
});
