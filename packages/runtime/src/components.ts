import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import {
  COMPONENT_IDS,
  LOCAL_SPEECH_MODEL_IDS,
  type ComponentId,
  type ComponentView,
  type LocalSpeechModelId,
} from '@listening/contracts';
import { DomainError } from '@listening/domain';
import { englishCtcModelPath } from '@listening/materials';
import { installedYtDlpPath, YT_DLP_VERSION } from './external-audio.js';
import { readComponentSettings } from './local-speech-models.js';
import { installedRuntimePath, removeInferenceRuntime } from './inference-runtimes.js';
import {
  extensionsDirectory,
  legacyCacheDirectories,
  findExecutable,
  managedEchogardenDirectory,
  venvPythonPath,
} from '@listening/platform';
import { componentBytes, managedComponentPath } from './component-files.js';
import { fileSize, MEDIA_TOOLS, mediaToolsDirectory, resolveMediaTool } from './media-tools.js';
import {
  localOcrConfiguration,
  resolveLocalInferenceEnvironmentPath,
  subtitleModelDirectory,
  subtitleModelInstallDirectory,
  subtitleModelMarker,
} from './local-ocr-environment.js';
import { localSpeechConfiguration } from './local-speech.js';
import { installedLocalSpeechModelPath, localSpeechModelViews } from './local-speech-models.js';
import {
  activeLocalModelDownloads,
  activeLocalRuntimeInstall,
  queueLocalModelDownload,
  queueLocalRuntimeInstall,
} from './local-model-jobs.js';
import { localInferenceBusy, withLocalInferenceSlot } from './local-inference-slot.js';
import { runTool } from './media.js';
import type { Runtime } from './runtime.js';

const require = createRequire(import.meta.url);
const mib = 1024 ** 2;

export function findPdfPython() {
  return process.env.LISTENING_DOCUMENT_PYTHON || venvPythonPath(pdfComponentDirectory());
}

export function pdfComponentDirectory(currentOnly = false) {
  if (process.env.LISTENING_DOCUMENT_ENV) return process.env.LISTENING_DOCUMENT_ENV;
  const current = join(extensionsDirectory(), 'pdf-export');
  if (currentOnly) return current;
  return (
    [current, ...legacyCacheDirectories().map((dir) => join(dir, 'documents'))].find((path) =>
      existsSync(venvPythonPath(path)),
    ) ?? current
  );
}

export async function pdfExportAvailable(signal?: AbortSignal) {
  const python = findPdfPython();
  if (!existsSync(python) && !process.env.LISTENING_DOCUMENT_PYTHON) return false;
  try {
    await runTool(python, ['-c', 'import reportlab, docx'], 5000, signal);
    return true;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

export function echoComponentDirectory(dataDir: string) {
  return managedEchogardenDirectory(dataDir);
}

export function hasEchogarden(dataDir: string) {
  if (fileSize(join(echoComponentDirectory(dataDir), 'installed.json'))) return true;
  if (process.env.LISTENING_DESKTOP === '1') return false;
  try {
    return Boolean(require.resolve('echogarden'));
  } catch {
    return false;
  }
}

export function hasLocalAlignment(dir: string) {
  return Boolean(fileSize(englishCtcModelPath()) || hasEchogarden(dir));
}

function modelId(id: ComponentId): id is LocalSpeechModelId {
  return LOCAL_SPEECH_MODEL_IDS.some((candidate) => candidate === id);
}

function activeInstall(runtime: Runtime, id: ComponentId) {
  if (id === 'local-runtime') return activeLocalRuntimeInstall(runtime);
  if (modelId(id))
    return activeLocalModelDownloads(runtime).find((job) => job.modelId === id)?.id ?? null;
  const row = runtime.store.db
    .prepare(
      `SELECT id FROM records WHERE collection='jobs' AND status IN ('queued','running')
        AND json_extract(json,'$.type')='component_install'
        AND json_extract(json,'$.input.componentId')=? ORDER BY created_at,id LIMIT 1`,
    )
    .get(id);
  return typeof row?.id === 'string' ? row.id : null;
}

export function queueComponentInstall(runtime: Runtime, id: ComponentId) {
  if (id === 'local-runtime') return queueLocalRuntimeInstall(runtime);
  if (modelId(id)) return queueLocalModelDownload(runtime, id);
  return runtime.store.transaction(
    () =>
      activeInstall(runtime, id) ??
      runtime.jobs.enqueue('component_install', { componentId: id }).id,
  );
}

function removablePath(runtime: Runtime, id: ComponentId) {
  if (id === 'ffmpeg') return mediaToolsDirectory(runtime.dir);
  if (id === 'yt-dlp' && !process.env.LISTENING_YT_DLP)
    return installedYtDlpPath(runtime.dir) ?? undefined;
  if (id === 'echogarden') return echoComponentDirectory(runtime.dir);
  if (id === 'english-ctc') return dirname(englishCtcModelPath());
  if (
    id === 'pdf-export' &&
    !process.env.LISTENING_DOCUMENT_PYTHON &&
    !process.env.LISTENING_DOCUMENT_ENV
  )
    return pdfComponentDirectory();
  if (
    id === 'local-runtime' &&
    !process.env.LISTENING_OCR_PYTHON &&
    !process.env.LISTENING_LOCAL_INFERENCE_ENV
  )
    return installedRuntimePath('cpu') ?? null;
  if (modelId(id)) return installedLocalSpeechModelPath(runtime.dir, id);
  return null;
}

function localPythonSupport() {
  const options = { allowedExtensions: process.platform === 'win32' ? ['.exe'] : [''] };
  return ['uv', 'python3.13', 'python3.12', 'python3.11', 'python3', 'python'].some((tool) =>
    Boolean(findExecutable(tool, [], options)),
  );
}

async function readyYtDlp(path: string | null, signal?: AbortSignal): Promise<boolean> {
  if (!path) return false;
  try {
    const output = (
      await runTool(
        path,
        ['--ignore-config', '--no-config-locations', '--no-plugin-dirs', '--version'],
        5000,
        signal,
      )
    ).trim();
    return process.env.LISTENING_YT_DLP
      ? /^\d{4}\.\d{2}\.\d{2}(?:[.\w-]*)$/u.test(output)
      : output === YT_DLP_VERSION;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

export async function componentViews(runtime: Runtime, local: boolean, signal?: AbortSignal) {
  const ytDlpPath = installedYtDlpPath(runtime.dir);
  const [whisper, ocr, pdf, models, ytDlpReady] = await Promise.all([
    localSpeechConfiguration(signal),
    localOcrConfiguration(signal),
    pdfExportAvailable(signal),
    localSpeechModelViews(runtime.dir),
    readyYtDlp(ytDlpPath, signal),
  ]);
  const tools = MEDIA_TOOLS.map((tool) => resolveMediaTool(tool, runtime.dir));
  const haveTools = tools.every(Boolean);
  const managedTools = tools.some((tool) => tool?.source === 'managed');
  const runtimePath = resolveLocalInferenceEnvironmentPath();
  const { ffmpegSource } = readComponentSettings(runtime.dir);
  const subtitlePath =
    local && !process.env.LISTENING_OCR_PYTHON
      ? ocr.configured
        ? await subtitleModelDirectory(signal).catch(() => undefined)
        : subtitleModelInstallDirectory()
      : undefined;
  const ctcPath = englishCtcModelPath();
  const ctc = fileSize(ctcPath);
  const echo = fileSize(join(echoComponentDirectory(runtime.dir), 'installed.json'));
  const pythonNotice = localPythonSupport()
    ? undefined
    : '安装前请先安装 uv 或 Python 3.10 以上版本。';
  const views: Record<ComponentId, Partial<ComponentView>> = {
    'yt-dlp': {
      source: ytDlpReady ? (process.env.LISTENING_YT_DLP ? 'system' : 'managed') : 'missing',
      path: ytDlpPath ?? undefined,
      downloadBytes: process.platform === 'win32' ? 18 * mib : null,
    },
    ffmpeg: {
      source: haveTools ? (managedTools ? 'managed' : 'system') : 'missing',
      path: managedTools ? mediaToolsDirectory(runtime.dir) : tools[0]?.path,
      downloadBytes: ['auto', 'npmmirror'].includes(ffmpegSource)
        ? 59115099
        : ffmpegSource === 'gyan'
          ? 110 * mib
          : null,
      ...((process.platform !== 'win32' || process.arch !== 'x64') &&
      !process.env.LISTENING_FFMPEG_DOWNLOAD_URL &&
      ['auto', 'npmmirror', 'gyan'].includes(ffmpegSource)
        ? { installNotice: '请使用系统包管理器安装 FFmpeg 和 FFprobe。' }
        : {}),
    },
    'local-runtime': {
      source: whisper.configured
        ? process.env.LISTENING_OCR_PYTHON
          ? 'system'
          : 'managed'
        : 'missing',
      path: process.env.LISTENING_OCR_PYTHON || runtimePath,
      downloadBytes: 450 * mib,
      ...(pythonNotice && !process.env.LISTENING_OCR_PYTHON ? { installNotice: pythonNotice } : {}),
    },
    'subtitle-ocr': {
      source: ocr.configured
        ? process.env.LISTENING_OCR_PYTHON
          ? 'system'
          : 'managed'
        : 'missing',
      path: subtitlePath,
      downloadBytes: 25 * mib,
      ...(!whisper.configured && !process.env.LISTENING_OCR_PYTHON
        ? { installNotice: '请先安装本地语音与字幕推理环境。' }
        : {}),
    },
    'english-ctc': {
      source: ctc ? 'managed' : 'missing',
      path: ctcPath,
      installedBytes: ctc,
      downloadBytes: 365 * mib,
      ...(!whisper.configured && !process.env.LISTENING_CTC_PYTHON
        ? { installNotice: '请先安装本地语音与字幕推理环境。' }
        : {}),
    },
    echogarden: {
      source: echo ? 'managed' : hasEchogarden(runtime.dir) ? 'system' : 'missing',
      path: echo ? echoComponentDirectory(runtime.dir) : undefined,
      downloadBytes: 120 * mib,
    },
    'pdf-export': {
      source: pdf ? (process.env.LISTENING_DOCUMENT_PYTHON ? 'system' : 'managed') : 'missing',
      path: pdf ? findPdfPython() : undefined,
      downloadBytes: 30 * mib,
      ...(pythonNotice && !process.env.LISTENING_DOCUMENT_PYTHON
        ? { installNotice: pythonNotice }
        : {}),
    },
    'small.en': {},
    'large-v3-turbo': {},
  };
  for (const model of models) {
    views[model.id] = {
      source: model.state === 'ready' ? 'managed' : 'missing',
      path: installedLocalSpeechModelPath(runtime.dir, model.id),
      installedBytes: model.downloadedBytes,
      downloadBytes: model.sizeBytes,
    };
  }
  return Promise.all(
    COMPONENT_IDS.map(async (id): Promise<ComponentView> => {
      const view = views[id];
      const target = local
        ? id === 'subtitle-ocr'
          ? subtitlePath
          : removablePath(runtime, id)
        : null;
      const managed = target && (await managedComponentPath(runtime.dir, target).catch(() => null));
      // Read directory sizes only for installed components, when the component page is requested.
      const installedBytes =
        managed && view.installedBytes === undefined
          ? await componentBytes(managed).catch(() => 0)
          : (view.installedBytes ?? null);
      return {
        id,
        source: view.source ?? 'missing',
        downloadBytes: view.downloadBytes ?? null,
        installedBytes: local ? installedBytes : null,
        path: local ? (view.path ?? null) : null,
        jobId: activeInstall(runtime, id),
        removable: Boolean(
          managed && (installedBytes || (id === 'subtitle-ocr' && fileSize(subtitleModelMarker()))),
        ),
        ...(view.installNotice ? { installNotice: view.installNotice } : {}),
      };
    }),
  );
}

export function removeComponent(
  runtime: Runtime,
  id: ComponentId,
  owner: string,
  signal: AbortSignal,
) {
  if (id === 'local-runtime')
    return removeInferenceRuntime(runtime, 'cpu', owner, signal).then(() => ({ removed: true }));
  const conflict = () => {
    throw new DomainError('conflict', '组件正在使用或下载，请结束相关任务后再清理。');
  };
  if (activeInstall(runtime, id) || localInferenceBusy(runtime)) conflict();
  // Check running or queued jobs that can still consume files without an inference slot.
  if (runtime.jobs.nextWorkerRunAt() !== undefined) conflict();
  return withLocalInferenceSlot(
    runtime,
    owner,
    signal,
    async () => {
      let target =
        id === 'subtitle-ocr' && !process.env.LISTENING_OCR_PYTHON
          ? subtitleModelInstallDirectory()
          : removablePath(runtime, id);
      let marker: string | undefined;
      if (
        id === 'subtitle-ocr' &&
        !process.env.LISTENING_OCR_PYTHON &&
        !process.env.LISTENING_LOCAL_INFERENCE_ENV &&
        fileSize(subtitleModelMarker()) &&
        basename(subtitleModelMarker()) !== '.ready'
      ) {
        target = await subtitleModelDirectory(signal);
        const rel = relative(resolveLocalInferenceEnvironmentPath(), target);
        if (
          !rel ||
          rel.startsWith('..') ||
          isAbsolute(rel) ||
          basename(target) !== 'models' ||
          basename(dirname(target)) !== 'rapidocr'
        )
          throw new DomainError('validation_error', '只能清理受管虚拟环境中的字幕模型。');
        marker = await managedComponentPath(runtime.dir, subtitleModelMarker());
      }
      if (!target) throw new DomainError('validation_error', '此组件由系统或共享运行环境管理。');
      const path = await managedComponentPath(runtime.dir, target);
      if (activeInstall(runtime, id) || runtime.jobs.nextWorkerRunAt() !== undefined) conflict();
      await rm(path, { recursive: true, force: true });
      if (marker) await rm(marker, { force: true });
      return { removed: true };
    },
    conflict,
  );
}
