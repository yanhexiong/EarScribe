import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { inferenceRuntimeDirectory, venvPythonPath } from '@listening/platform';
import {
  installedRuntimePath,
  inferenceRuntimeViews,
  removeInferenceRuntime,
  runtimeMarker,
} from './inference-runtimes.js';
import { createRuntime } from './runtime.js';
import { queueLocalRuntimeInstall } from './local-model-jobs.js';
import {
  readComponentSettings,
  readLocalInferenceSettings,
  saveFfmpegSource,
  saveLocalInferenceSettings,
  saveLocalPythonIndex,
} from './local-speech-models.js';

let root: string;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

it('keeps legacy CPU data separate from new runtime slots and removes one slot at a time', async () => {
  root = await mkdtemp(join(tmpdir(), 'listening-device-slots-'));
  const ext = join(root, 'extensions');
  vi.stubEnv('LISTENING_EXTENSIONS_DIR', ext);
  vi.stubEnv('LISTENING_DATA_DIR', root);
  vi.stubEnv('LISTENING_LOCAL_INFERENCE_ENV', '');
  vi.stubEnv('LISTENING_OCR_PYTHON', '');
  const legacy = join(ext, 'local-inference');
  for (const path of [
    legacy,
    inferenceRuntimeDirectory('directml'),
    inferenceRuntimeDirectory('openvino'),
  ]) {
    const python = venvPythonPath(path);
    await mkdir(dirname(python), { recursive: true });
    await writeFile(python, 'fixture');
    if (path !== legacy) await writeFile(join(path, runtimeMarker), 'ready');
  }
  const runtime = await createRuntime(root);
  try {
    expect(installedRuntimePath('cpu')).toBe(legacy);
    expect(
      (await inferenceRuntimeViews(runtime, true, true)).filter((slot) => slot.state === 'ready'),
    ).toMatchObject([
      { id: 'cpu', legacy: true },
      { id: 'openvino', legacy: false },
      { id: 'directml', legacy: false },
    ]);
    await removeInferenceRuntime(runtime, 'openvino', 'fixture', new AbortController().signal);
    expect(installedRuntimePath('openvino')).toBeUndefined();
    expect(installedRuntimePath('cpu')).toBe(legacy);
    expect(installedRuntimePath('directml')).toBe(inferenceRuntimeDirectory('directml'));
    const cpu = queueLocalRuntimeInstall(runtime);
    const cuda = queueLocalRuntimeInstall(runtime, 'cuda');
    expect(cpu).not.toBe(cuda);
    expect(queueLocalRuntimeInstall(runtime, 'cuda')).toBe(cuda);
  } finally {
    runtime.store.close();
  }
});

it('upgrades old download settings and preserves unrelated keys and routing preferences', async () => {
  root = await mkdtemp(join(tmpdir(), 'listening-device-preferences-'));
  await writeFile(join(root, 'local-models.json'), '{"downloadSource":"https://huggingface.co"}');
  expect(readComponentSettings(root)).toMatchObject({ ffmpegSource: 'auto', pythonIndex: null });
  saveFfmpegSource(root, 'npmmirror');
  saveLocalInferenceSettings(root, {
    selectedProfiles: ['openvino', 'directml'],
    executionPreference: { speech: 'vulkan', alignment: 'openvino-npu', ocr: 'auto' },
  });
  await saveLocalPythonIndex(root, 'https://pypi.tuna.tsinghua.edu.cn/simple');
  expect(readComponentSettings(root).ffmpegSource).toBe('npmmirror');
  expect(readLocalInferenceSettings(root)).toMatchObject({
    selectedProfiles: ['openvino', 'directml'],
    executionPreference: { speech: 'vulkan' },
  });
  expect(() => saveFfmpegSource(root, 'http://example.com/media.zip')).toThrow('HTTPS');
});
