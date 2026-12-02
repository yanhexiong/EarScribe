import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import { extensionsDirectory, legacyCacheDirectories } from '@listening/platform';
import {
  FFMPEG_SOURCES,
  INFERENCE_DEVICES,
  INFERENCE_PROFILES,
  SPEECH_INFERENCE_DEVICES,
  type ComponentSettings,
  type LocalInferenceSettings,
  type LocalSpeechModelId,
  type LocalSpeechModelView,
} from '@listening/contracts';
import {
  localSpeechModelSpec,
  LOCAL_SPEECH_MODELS,
  type LocalSpeechModelSpec,
} from './local-speech-catalog.js';
import { readSpeechPerformance } from './speech-performance.js';

export const DEFAULT_MODEL_SOURCE = 'https://huggingface.co';
export const localInferenceSettingsSchema = z
  .object({
    selectedProfiles: z.array(z.enum(INFERENCE_PROFILES)).max(INFERENCE_PROFILES.length),
    executionPreference: z.union([
      z.literal('auto'),
      z
        .object({
          speech: z.enum(SPEECH_INFERENCE_DEVICES),
          alignment: z.enum(INFERENCE_DEVICES),
          ocr: z.enum(INFERENCE_DEVICES),
        })
        .strict(),
    ]),
  })
  .strict();
const settingsSchema = z
  .object({
    downloadSource: z.string().url(),
    pythonIndex: z.string().nullable().optional(),
    ffmpegSource: z.string().optional(),
    inference: localInferenceSettingsSchema.optional(),
  })
  .strict();
const readySchema = z
  .object({
    fingerprint: z.string(),
    files: z.array(z.object({ name: z.string(), size: z.number(), mtimeMs: z.number() }).strict()),
  })
  .strict();

export function modelFingerprint(spec: LocalSpeechModelSpec): string {
  return createHash('sha256').update(JSON.stringify(spec)).digest('hex');
}
export function localSpeechModelPath(dir: string, modelId: string): string {
  localSpeechModelSpec(modelId);
  return join(extensionsDirectory(), 'models', 'whisper', modelId);
}

export function installedLocalSpeechModelPath(dir: string, modelId: string): string {
  const current = localSpeechModelPath(dir, modelId);
  const paths = [
    current,
    ...[dir, ...legacyCacheDirectories(dir)].map((root) =>
      join(root, 'models', 'faster-whisper', modelId),
    ),
  ];
  return (
    paths.find((path) => existsSync(join(path, '.ready.json'))) ?? paths.find(existsSync) ?? current
  );
}

export function validateModelSource(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DomainError('validation_error', '请填写有效的 HTTPS 模型下载源地址');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new DomainError(
      'validation_error',
      '模型下载源必须使用 HTTPS，且不能带账号、查询参数或片段',
    );
  return url.href.replace(/\/+$/, '');
}

export function validatePythonIndex(value: string | null): string | null {
  if (value === null) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DomainError('validation_error', '请填写有效的 Python 软件包源地址');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new DomainError(
      'validation_error',
      'Python 软件包源必须使用 HTTP 或 HTTPS，且不能包含账号信息或查询参数',
    );
  return url.href.replace(/\/+$/u, '');
}

export function validateFfmpegSource(value: string): string {
  const source = value.trim();
  if (FFMPEG_SOURCES.some((preset) => preset === source)) return source;
  const url = URL.parse(source);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new DomainError('validation_error', 'FFmpeg 下载源必须是有效的 HTTPS 地址。');
  return url.href;
}

interface LocalModelSettings extends ComponentSettings {
  inference: LocalInferenceSettings;
}

function readLocalModelSettings(dir: string): LocalModelSettings {
  const defaultInference = {
    selectedProfiles: [],
    executionPreference: 'auto',
  } satisfies LocalInferenceSettings;
  try {
    const value: unknown = JSON.parse(readFileSync(join(dir, 'local-models.json'), 'utf8'));
    const parsed = settingsSchema.parse(value);
    return {
      downloadSource: validateModelSource(parsed.downloadSource),
      pythonIndex:
        parsed.pythonIndex === undefined ? null : validatePythonIndex(parsed.pythonIndex),
      ffmpegSource: validateFfmpegSource(parsed.ffmpegSource ?? 'auto'),
      inference: parsed.inference ?? defaultInference,
    };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return {
        downloadSource: DEFAULT_MODEL_SOURCE,
        pythonIndex: null,
        ffmpegSource: 'auto',
        inference: defaultInference,
      };
    throw new Error('本地模型下载设置无法读取，请检查 local-models.json。', { cause: error });
  }
}

export async function readLocalModelSource(dir: string): Promise<string> {
  return readLocalModelSettings(dir).downloadSource;
}

export async function readLocalPythonIndex(dir: string): Promise<string | null> {
  return readLocalModelSettings(dir).pythonIndex;
}

export function readComponentSettings(dir: string): ComponentSettings {
  const { downloadSource, pythonIndex, ffmpegSource } = readLocalModelSettings(dir);
  return { downloadSource, pythonIndex, ffmpegSource };
}

export function saveFfmpegSource(dir: string, value: string): ComponentSettings {
  writeLocalModelSettings(dir, {
    ...readLocalModelSettings(dir),
    ffmpegSource: validateFfmpegSource(value),
  });
  return readComponentSettings(dir);
}

export function readLocalInferenceSettings(dir: string): LocalInferenceSettings {
  return readLocalModelSettings(dir).inference;
}

export function saveLocalInferenceSettings(
  dir: string,
  input: LocalInferenceSettings,
): LocalInferenceSettings {
  const inference = localInferenceSettingsSchema.parse(input);
  inference.selectedProfiles = [...new Set(inference.selectedProfiles)];
  writeLocalModelSettings(dir, { ...readLocalModelSettings(dir), inference });
  return inference;
}

export async function saveLocalModelSource(dir: string, source: string): Promise<void> {
  const downloadSource = validateModelSource(source);
  writeLocalModelSettings(dir, { ...readLocalModelSettings(dir), downloadSource });
}

export async function saveLocalPythonIndex(dir: string, pythonIndex: string | null): Promise<void> {
  writeLocalModelSettings(dir, {
    ...readLocalModelSettings(dir),
    pythonIndex: validatePythonIndex(pythonIndex),
  });
}

function writeLocalModelSettings(dir: string, settings: LocalModelSettings): void {
  const file = join(dir, 'local-models.json');
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(settings), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {}
    throw error;
  }
}

async function fileStamp(directory: string, name: string) {
  const value = await stat(join(directory, name));
  return { name, size: value.size, mtimeMs: value.mtimeMs };
}

/** Written only after every pinned file has passed its SHA256 verification. */
export async function markLocalSpeechModelReady(dir: string, spec: LocalSpeechModelSpec) {
  const directory = localSpeechModelPath(dir, spec.id);
  const files = await Promise.all(spec.files.map((file) => fileStamp(directory, file.name)));
  if (files.some((file, index) => file.size !== spec.files[index]!.size))
    throw new Error('本地模型文件大小不一致，请重新下载。');
  const marker = join(directory, '.ready.json');
  await writeFile(marker + '.tmp', JSON.stringify({ fingerprint: modelFingerprint(spec), files }), {
    mode: 0o600,
  });
  await rename(marker + '.tmp', marker);
}

export async function localSpeechModelReady(
  dir: string,
  spec: LocalSpeechModelSpec,
  directory = installedLocalSpeechModelPath(dir, spec.id),
): Promise<boolean> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(directory, '.ready.json'), 'utf8'));
    const marker = readySchema.parse(raw);
    if (marker.fingerprint !== modelFingerprint(spec) || marker.files.length !== spec.files.length)
      return false;
    const current = await Promise.all(spec.files.map((file) => fileStamp(directory, file.name)));
    return current.every((file, index) => {
      const saved = marker.files[index]!;
      return (
        file.name === saved.name &&
        file.size === spec.files[index]!.size &&
        file.size === saved.size &&
        file.mtimeMs === saved.mtimeMs
      );
    });
  } catch {
    return false;
  }
}

export async function resolveLocalSpeechModelDirectory(
  dir: string,
  modelId: LocalSpeechModelId,
): Promise<string> {
  const spec = localSpeechModelSpec(modelId);
  if (!(await localSpeechModelReady(dir, spec)))
    throw new DomainError(
      'validation_error',
      '本地语音模型尚未下载完成或文件已改变，请在转写对话框中下载模型。',
    );
  return installedLocalSpeechModelPath(dir, spec.id);
}

export async function localSpeechModelViews(dir: string): Promise<LocalSpeechModelView[]> {
  return Promise.all(
    LOCAL_SPEECH_MODELS.map(async (spec) => {
      const directory = installedLocalSpeechModelPath(dir, spec.id);
      let downloadedBytes = 0;
      for (const file of spec.files) {
        for (const suffix of ['', '.part']) {
          try {
            downloadedBytes += Math.min(
              file.size,
              (await stat(join(directory, file.name + suffix))).size,
            );
            break;
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
              throw error;
          }
        }
      }
      const ready = await localSpeechModelReady(dir, spec);
      return {
        id: spec.id,
        name: spec.id === 'small.en' ? 'small.en（推荐）' : 'large-v3-turbo（更准，更慢）',
        sizeBytes: spec.files.reduce((sum, file) => sum + file.size, 0),
        downloadedBytes,
        state: ready ? 'ready' : downloadedBytes ? 'partial' : 'missing',
        downloadJobId: null,
        secondsPerAudioSecond:
          (await readSpeechPerformance(dir, 'local:' + spec.id)) ?? spec.baselineRtf,
      };
    }),
  );
}
