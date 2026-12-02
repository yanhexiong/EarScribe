import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import {
  cacheDirectory,
  extensionsDirectory,
  localRuntimeDirectory,
  venvPythonPath,
} from '@listening/platform';
import { runTool } from './media.js';
import { fallbackRuntimePath } from './inference-runtimes.js';

export function resolveLocalOcrCpuLayout(
  logicalCpus = availableParallelism(),
  override = process.env.LISTENING_OCR_CPU_THREADS,
  workerOverride = process.env.LISTENING_OCR_WORKERS,
) {
  const available = Math.max(1, Number.isSafeInteger(logicalCpus) ? logicalCpus : 1);
  const parsed = override === undefined || override.trim() === '' ? NaN : Number(override);
  const hasOverride = Number.isSafeInteger(parsed) && parsed > 0;
  const requested = hasOverride ? parsed : Math.min(8, Math.floor(available / 2));
  const budget = Math.max(1, Math.min(available, requested));
  const requestedWorkers = Number(workerOverride);
  const workers = Math.max(
    1,
    Math.min(
      8,
      budget,
      Number.isSafeInteger(requestedWorkers) && requestedWorkers > 0 ? requestedWorkers : 4,
    ),
  );
  return { budget, workers, intraThreads: Math.max(1, Math.floor(budget / workers)) };
}

/** Share the configured CPU budget between frame decoding and overlapping OCR inference. */
export function resolveLocalOcrFramePipelineCpuLayout(
  logicalCpus = availableParallelism(),
  override = process.env.LISTENING_OCR_CPU_THREADS,
  workerOverride = process.env.LISTENING_OCR_WORKERS,
) {
  const total = resolveLocalOcrCpuLayout(logicalCpus, override, workerOverride);
  const decodeThreads = total.budget >= 8 ? 2 : total.budget >= 2 ? 1 : 0;
  const ocrBudget = Math.max(1, total.budget - decodeThreads);
  const targetIntraThreads = ocrBudget >= 6 ? 2 : 1;
  const workers = Math.max(1, Math.min(total.workers, Math.floor(ocrBudget / targetIntraThreads)));
  return {
    totalBudget: total.budget,
    decodeThreads,
    ocrBudget,
    workers,
    intraThreads: Math.max(1, Math.floor(ocrBudget / workers)),
  };
}

/** Keep interactive capability checks and the OCR child on the same interpreter. */
export function resolveLocalOcrPython(): string {
  if (process.env.LISTENING_OCR_PYTHON) return process.env.LISTENING_OCR_PYTHON;
  const cache = cacheDirectory();
  const shared = venvPythonPath(resolveLocalInferenceEnvironmentPath());
  if (process.env.LISTENING_OCR_DEVICE === 'cuda')
    return venvPythonPath(join(cache, 'rapidocr-cuda'));
  if (process.env.LISTENING_LOCAL_INFERENCE_ENV) return shared;
  return [shared, venvPythonPath(join(cache, 'rapidocr'))].find(existsSync) ?? shared;
}

/** Return the shared venv path, unless an explicit interpreter already names the environment. */
export function resolveLocalInferenceEnvironmentPath(): string {
  return process.env.LISTENING_LOCAL_INFERENCE_ENV
    ? localRuntimeDirectory()
    : (fallbackRuntimePath() ?? localRuntimeDirectory());
}

export function subtitleModelMarker() {
  const current = join(subtitleModelInstallDirectory(), '.ready');
  const legacy = join(resolveLocalInferenceEnvironmentPath(), '.subtitle-models-ready');
  return existsSync(current) || !existsSync(legacy) ? current : legacy;
}

export function installedSubtitleModelDirectory() {
  const current = subtitleModelInstallDirectory();
  return existsSync(join(current, '.ready')) ? current : undefined;
}

export function subtitleModelInstallDirectory() {
  return join(extensionsDirectory(), 'models', 'subtitle-ocr');
}

export async function subtitleModelDirectory(signal?: AbortSignal) {
  const current = installedSubtitleModelDirectory();
  if (current) return current;
  const raw = await runTool(
    resolveLocalOcrPython(),
    [
      '-c',
      'import sys; from pathlib import Path; from importlib.util import find_spec; sys.stdout.reconfigure(encoding="utf-8"); print(Path(find_spec("rapidocr").origin).parent / "models")',
    ],
    5000,
    signal,
  );
  return resolve(raw.trim());
}

export async function localOcrConfiguration(signal?: AbortSignal) {
  if (
    process.env.LISTENING_DESKTOP === '1' &&
    !process.env.LISTENING_OCR_PYTHON &&
    !existsSync(subtitleModelMarker())
  )
    return { configured: false, reason: '请先下载本地字幕 OCR 模型。' };
  try {
    const result = await runTool(
      resolveLocalOcrPython(),
      [
        '-c',
        "import importlib.util; print('ready' if importlib.util.find_spec('rapidocr') else 'missing')",
      ],
      3000,
      signal,
    );
    if (result.trim() === 'ready') return { configured: true, reason: null };
  } catch {
    signal?.throwIfAborted();
  }
  return { configured: false, reason: '本地 OCR 运行环境未安装。' };
}
