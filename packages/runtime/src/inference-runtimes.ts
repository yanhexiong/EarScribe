import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import {
  INFERENCE_PROFILES,
  type InferenceRuntimeSlot,
  type InferenceProfile,
  type InferenceDevice,
  type InferenceWorkload,
  type LocalHardwareRecommendation,
} from '@listening/contracts';
import { z } from 'zod';
import {
  inferenceRuntimeDirectory,
  localRuntimeDirectory,
  venvPythonPath,
  extensionsDirectory,
} from '@listening/platform';
import { DomainError } from '@listening/domain';
import { componentBytes, managedComponentPath } from './component-files.js';
import { activeLocalRuntimeInstall } from './local-model-jobs.js';
import { localInferenceBusy, withLocalInferenceSlot } from './local-inference-slot.js';
import { readLocalInferenceSettings } from './local-speech-models.js';
import { hardwareRecommendation } from './local-hardware.js';
import type { Runtime } from './runtime.js';

export const runtimeMarker = '.listening-runtime-ready';
export const inferenceDiagnosticsSchema = z.object({
  actualProfile: z.enum(INFERENCE_PROFILES),
  actualDevice: z.string().min(1),
  executionProvider: z.string().min(1),
  fallbackReason: z.string().nullable(),
});
export const vulkanModulePath = (slot: string) =>
  join(slot, 'node_modules', '@fugood', 'whisper.node', 'lib', 'index.js');

export function installedRuntimePath(id: InferenceProfile) {
  const slot = inferenceRuntimeDirectory(id);
  if (existsSync(join(slot, runtimeMarker)) && existsSync(venvPythonPath(slot))) return slot;
  const fallback = localRuntimeDirectory();
  if (id === 'cpu' && fallback !== slot && existsSync(venvPythonPath(fallback))) return fallback;
  return undefined;
}

export function supportedRuntimePlatform(
  id: InferenceProfile,
  os = process.platform,
  arch = process.arch,
) {
  if (id === 'cpu') return true;
  return arch === 'x64' && (os === 'win32' || (os === 'linux' && id !== 'directml'));
}

export async function inferenceRuntimeViews(
  runtime: Runtime,
  local: boolean,
  size: boolean,
): Promise<InferenceRuntimeSlot[]> {
  return Promise.all(
    INFERENCE_PROFILES.map(async (id) => {
      const path = installedRuntimePath(id);
      const legacy = Boolean(path && path !== inferenceRuntimeDirectory(id));
      const external =
        id === 'cpu' &&
        Boolean(process.env.LISTENING_OCR_PYTHON || process.env.LISTENING_LOCAL_INFERENCE_ENV);
      const jobId = activeLocalRuntimeInstall(runtime, id);
      const managed =
        path && local && !external
          ? await managedComponentPath(runtime.dir, path).catch(() => null)
          : null;
      return {
        id,
        state: jobId ? 'installing' : path || external ? 'ready' : 'missing',
        jobId,
        legacy,
        path: local
          ? (path ?? (external ? (process.env.LISTENING_OCR_PYTHON ?? null) : null))
          : null,
        installedBytes: size && managed ? await componentBytes(managed).catch(() => null) : null,
        removable: Boolean(managed),
        speechFormats:
          id === 'openvino'
            ? ['openvino-ir', 'ctranslate2']
            : id === 'directml'
              ? ['ggml-vulkan', 'ctranslate2']
              : ['ctranslate2'],
      };
    }),
  );
}

export async function removeInferenceRuntime(
  runtime: Runtime,
  id: InferenceProfile,
  owner: string,
  signal: AbortSignal,
) {
  const conflict = () => {
    throw new DomainError('conflict', '组件正在使用或下载，请结束相关任务后再清理。');
  };
  if (activeLocalRuntimeInstall(runtime, id) || localInferenceBusy(runtime)) conflict();
  return withLocalInferenceSlot(
    runtime,
    owner,
    signal,
    async () => {
      if (activeLocalRuntimeInstall(runtime, id)) conflict();
      if (
        id === 'cpu' &&
        (process.env.LISTENING_LOCAL_INFERENCE_ENV || process.env.LISTENING_OCR_PYTHON)
      )
        throw new DomainError('validation_error', '只能管理受管扩展目录内的组件。');
      const path = installedRuntimePath(id);
      if (path)
        await rm(await managedComponentPath(runtime.dir, path), { recursive: true, force: true });
      return { removed: id };
    },
    conflict,
  );
}

type Target = Exclude<InferenceDevice, 'auto'>;
export interface InferenceRoute {
  device: Target;
  profile: InferenceProfile;
  python: string;
  slot?: string;
  env: NodeJS.ProcessEnv;
  name?: string;
}

const deviceProfile: Record<Target, InferenceProfile> = {
  cpu: 'cpu',
  'openvino-npu': 'openvino',
  'openvino-gpu': 'openvino',
  directml: 'directml',
  vulkan: 'directml',
  cuda: 'cuda',
};
const autoTargets: Record<InferenceWorkload, Target[]> = {
  speech: ['cuda', 'vulkan', 'openvino-npu', 'openvino-gpu', 'cpu'],
  alignment: ['cuda', 'directml', 'openvino-npu', 'openvino-gpu', 'cpu'],
  ocr: ['cuda', 'directml', 'openvino-gpu', 'openvino-npu', 'cpu'],
};

export function chooseInferenceDevices(
  workload: InferenceWorkload,
  preference: InferenceDevice,
  installed: InferenceProfile[],
  hardware: LocalHardwareRecommendation | undefined,
  strict = false,
): Target[] {
  const requested = preference === 'directml' && workload === 'speech' ? 'vulkan' : preference;
  if (requested !== 'auto') return strict || requested === 'cpu' ? [requested] : [requested, 'cpu'];
  const auto = autoTargets[workload].filter((device) => {
    if (device === 'cpu') return true;
    if (!installed.includes(deviceProfile[device]) || !hardware) return false;
    if (device === 'openvino-npu')
      return hardware.npus.some((npu) => npu.vendor === 'intel' && npu.status === 'ready');
    if (device === 'openvino-gpu')
      return hardware.gpus.some((gpu) => gpu.vendor === 'intel' && gpu.status === 'ready');
    return hardware.profiles.some(
      (profile) => profile.id === deviceProfile[device] && profile.supported,
    );
  });
  return strict ? auto.slice(0, 1) : auto;
}

export function fallbackRuntimePath() {
  return INFERENCE_PROFILES.map((profile) => installedRuntimePath(profile)).find(Boolean);
}

export async function resolveInferenceRoutes(
  dir: string,
  workload: InferenceWorkload,
  legacyPython: string,
) {
  const settings = readLocalInferenceSettings(dir);
  const options = settings.executionPreference;
  const preference = options === 'auto' ? 'auto' : options[workload];
  const forced =
    process.env.LISTENING_INFERENCE_DEVICE ??
    (workload === 'ocr' ? process.env.LISTENING_OCR_DEVICE : undefined);
  const preferred =
    forced && Object.hasOwn(deviceProfile, forced) && (forced !== 'vulkan' || workload === 'speech')
      ? (forced as Target)
      : preference;
  const strict = process.env.LISTENING_INFERENCE_STRICT === '1';
  const installed = INFERENCE_PROFILES.filter((profile) => installedRuntimePath(profile));
  const hardware =
    installed.some((id) => id !== 'cpu') || (preferred !== 'auto' && preferred !== 'cpu')
      ? await hardwareRecommendation().catch(() => undefined)
      : undefined;
  const targets = chooseInferenceDevices(workload, preferred, installed, hardware, strict);
  const routes: InferenceRoute[] = [];
  const unavailable: string[] = [];
  for (const device of targets) {
    const wanted = deviceProfile[device];
    const chosen = device === 'cpu' ? (installed[0] ?? 'cpu') : wanted;
    const slot = installedRuntimePath(chosen);
    if (
      device !== 'cpu' &&
      !slot &&
      !(device === 'cuda' && workload === 'ocr' && process.env.LISTENING_OCR_DEVICE === 'cuda')
    ) {
      unavailable.push(device + ' runtime is unavailable');
      continue;
    }
    const gpu = ['directml', 'vulkan'].includes(device)
      ? hardware?.gpus
          .filter((gpu) => gpu.status === 'ready' && gpu.dx12 !== false)
          .sort(
            (left, right) =>
              Number(right.discrete) - Number(left.discrete) ||
              (right.vramBytes ?? 0) - (left.vramBytes ?? 0),
          )[0]
      : undefined;
    if (device === 'vulkan' && (!slot || !existsSync(vulkanModulePath(slot)))) {
      unavailable.push('Vulkan Whisper addon is unavailable');
      continue;
    }
    if (device === 'directml' && hardware && !gpu) {
      unavailable.push('DirectML could not detect a DX12 adapter');
      continue;
    }
    const external = device === 'cpu' ? process.env.LISTENING_OCR_PYTHON : undefined;
    const interpreter = external || (slot ? venvPythonPath(slot) : legacyPython);
    const name =
      gpu?.name ??
      (device === 'openvino-npu'
        ? hardware?.npus.find((npu) => npu.vendor === 'intel' && npu.status === 'ready')?.name
        : device === 'openvino-gpu' || device === 'cuda'
          ? hardware?.gpus.find(
              (gpu) =>
                gpu.vendor === (device === 'cuda' ? 'nvidia' : 'intel') && gpu.status === 'ready',
            )?.name
          : undefined);
    routes.push({
      device,
      profile: external ? 'cpu' : chosen,
      python: interpreter,
      slot,
      name,
      env: {
        LISTENING_INFERENCE_DEVICE: device,
        LISTENING_INFERENCE_PROFILE: external ? 'cpu' : chosen,
        LISTENING_DML_ADAPTER_ID:
          gpu?.adapterIndex === undefined ? undefined : String(gpu.adapterIndex),
        LISTENING_INFERENCE_DEVICE_NAME:
          device === 'vulkan' && hardware?.gpus.filter((gpu) => gpu.status === 'ready').length !== 1
            ? undefined
            : name,
        LISTENING_INFERENCE_CACHE: join(extensionsDirectory(), 'runtimes', chosen, 'cache'),
        LISTENING_OPENVINO_EP_LIBS:
          chosen === 'openvino' && slot
            ? join(slot, 'ort-openvino', 'openvino', 'libs')
            : undefined,
        LISTENING_INFERENCE_STRICT: strict ? '1' : undefined,
      },
    });
  }
  return { routes, unavailable, strict };
}
