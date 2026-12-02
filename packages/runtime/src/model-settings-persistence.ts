import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import {
  effectiveModelProtocol,
  MODEL_PROVIDER_PROTOCOLS,
  modelProtocolIssue,
  supportsChatStructuredOutput,
} from '@listening/contracts';
import type {
  ModelFeatureSelection,
  ModelProviderCapability,
  ModelProviderProtocol,
  ModelProviderRecord,
  ModelSettingsConfig,
} from '@listening/contracts';
import { restrictFilePermissions } from '@listening/platform';
import { defaultV1ProviderSlots, type V1ProviderSlot } from './provider-config.js';

const capabilitySchema = z.enum(['text', 'vision', 'speech', 'tts']);
const protocolSchema = z.enum(MODEL_PROVIDER_PROTOCOLS);
const structuredSchema = z.enum(['json_schema', 'json_object', 'prompt']);
const modelSchema = z
  .object({
    id: z.string().min(1).max(200),
    label: z.string().max(200).optional(),
    protocol: protocolSchema.optional(),
    structuredOutput: structuredSchema.optional(),
    voice: z.string().trim().min(1).max(200).optional(),
    capabilities: z.array(capabilitySchema).max(4),
  })
  .strict();
const providerSchema = z
  .object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    protocol: protocolSchema,
    baseURL: z.string().min(1).max(4000),
    apiKey: z.string().trim().max(5000),
    structuredOutput: structuredSchema.optional(),
    models: z.array(modelSchema).max(1000),
  })
  .strict();
const selectionSchema = z
  .object({
    providerId: z.string().min(1).max(100),
    model: z.string().max(200),
  })
  .strict();
const featureAssignmentSchema = selectionSchema.nullable().or(z.literal('off'));
export const modelSettingsSchema = z
  .object({
    version: z.literal(2),
    providers: z.array(providerSchema).max(500),
    features: z
      .object({
        defaultText: featureAssignmentSchema,
        translation: featureAssignmentSchema,
        cloze: featureAssignmentSchema,
        summary: featureAssignmentSchema,
        subtitleVision: featureAssignmentSchema,
        speech: featureAssignmentSchema,
        tts: featureAssignmentSchema.optional().default(null),
      })
      .strict(),
    documentParser: z
      .object({
        baseURL: z.string().max(4000),
        model: z.string().max(200),
        apiKey: z.string().trim().max(5000),
      })
      .strict(),
  })
  .strict()
  .transform((settings) => ({
    ...settings,
    features: {
      ...settings.features,
      defaultText: settings.features.defaultText === 'off' ? null : settings.features.defaultText,
      speech: settings.features.speech === 'off' ? null : settings.features.speech,
      tts: settings.features.tts === 'off' ? null : settings.features.tts,
    },
  }));
export const modelServiceURL = z
  .string()
  .url()
  .refine(
    (value) => {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    },
    { message: '服务地址必须使用 HTTP 或 HTTPS，且不能包含凭证、查询参数或片段' },
  );

export type SettingsSource = 'missing' | 'legacy' | 'v2' | 'invalid';
export interface SettingsRead {
  settings: ModelSettingsConfig;
  source: SettingsSource;
  originalBytes?: Buffer;
}
export interface ModelSettingsFileOperations {
  rename(source: string, destination: string): void;
}

export function parseModelSettingsValue(value: unknown): ModelSettingsConfig {
  const parsed = modelSettingsSchema.safeParse(value);
  if (!parsed.success) throw new Error('模型配置文件格式无效');
  return parsed.data;
}

export function readModelSettingsFile(dir: string): SettingsRead {
  let bytes: Buffer;
  try {
    bytes = readFileSync(join(dir, 'secrets.json'));
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return { settings: defaultModelSettings(), source: 'missing' };
    return { settings: defaultModelSettings(), source: 'invalid' };
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return { settings: defaultModelSettings(), source: 'invalid', originalBytes: bytes };
  }
  if (isRecord(value) && value.version === 2) {
    const parsed = modelSettingsSchema.safeParse(value);
    return parsed.success
      ? { settings: parsed.data, source: 'v2', originalBytes: bytes }
      : { settings: defaultModelSettings(), source: 'invalid', originalBytes: bytes };
  }
  if (isRecord(value) && (!('version' in value) || value.version === 1)) {
    return { settings: migrateLegacy(value), source: 'legacy', originalBytes: bytes };
  }
  return { settings: defaultModelSettings(), source: 'invalid', originalBytes: bytes };
}

export function persistModelSettings(
  dir: string,
  settings: ModelSettingsConfig,
  previous: SettingsRead,
  fileOperations: ModelSettingsFileOperations = { rename: renameSync },
): void {
  const normalizedSettings = modelSettingsSchema.parse(settings);
  validateWritableSettings(normalizedSettings, previous.settings);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (previous.source === 'invalid') throw new Error('现有模型配置无法安全读取，未更改原文件');
  if (previous.source === 'legacy' && previous.originalBytes)
    backupLegacy(dir, previous.originalBytes);
  atomicWrite(
    dir,
    'secrets.json',
    JSON.stringify(normalizedSettings, null, 2),
    fileOperations.rename,
  );
}

function readV1ProviderSlots(bytes?: Buffer): {
  text: V1ProviderSlot;
  speech: V1ProviderSlot;
  ocr: V1ProviderSlot;
} {
  const defaults = defaultV1ProviderSlots();
  let stored: Record<string, unknown> = {};
  if (bytes) {
    try {
      const value: unknown = JSON.parse(bytes.toString('utf8')) as unknown;
      if (isRecord(value)) stored = value;
    } catch {
      return defaults;
    }
  }
  const merge = (kind: keyof typeof defaults): V1ProviderSlot => {
    const source = isRecord(stored[kind]) ? stored[kind] : {};
    return {
      baseURL: typeof source.baseURL === 'string' ? source.baseURL : defaults[kind].baseURL,
      model: typeof source.model === 'string' ? source.model : defaults[kind].model,
      apiKey: (typeof source.apiKey === 'string' ? source.apiKey : defaults[kind].apiKey).trim(),
    };
  };
  return { text: merge('text'), speech: merge('speech'), ocr: merge('ocr') };
}

export function defaultModelSettings(): ModelSettingsConfig {
  return {
    version: 2,
    providers: [],
    features: {
      defaultText: null,
      translation: null,
      cloze: null,
      summary: null,
      subtitleVision: null,
      speech: null,
      tts: null,
    },
    documentParser: { ...defaultV1ProviderSlots().ocr },
  };
}

function migrateLegacy(value: Record<string, unknown>): ModelSettingsConfig {
  const slots = readV1ProviderSlots(Buffer.from(JSON.stringify(value)));
  const text = makeLegacyProvider('text', slots.text);
  const speech = makeLegacyProvider('speech', slots.speech);
  return {
    version: 2,
    providers: [text.provider, speech.provider],
    features: {
      defaultText: text.selection,
      // V1 used the text provider for visual subtitle recognition; retain that capability for compatibility.
      // The other features inherit defaultText so users can detach or disable them in settings.
      translation: null,
      cloze: null,
      summary: null,
      subtitleVision: null,
      speech: speech.selection,
      tts: null,
    },
    documentParser: { ...slots.ocr },
  };
}

function makeLegacyProvider(
  kind: 'text' | 'speech',
  config: V1ProviderSlot,
): {
  provider: ModelProviderRecord;
  selection: ModelFeatureSelection | null;
} {
  const id = kind === 'text' ? 'legacy-text' : 'legacy-speech';
  return {
    provider: {
      id,
      name: kind === 'text' ? '文字模型' : '语音转写',
      protocol: kind === 'text' ? 'openai-chat' : 'openai-audio',
      baseURL: config.baseURL,
      apiKey: config.apiKey,
      ...(kind === 'text' ? { structuredOutput: 'json_schema' as const } : {}),
      models: config.model
        ? [
            {
              id: config.model,
              // V1 shared its text provider with image OCR; keep vision for compatibility,
              // and let the user uncheck that capability in model settings.
              capabilities: kind === 'text' ? ['text', 'vision'] : ['speech'],
            },
          ]
        : [],
    },
    selection: config.model ? { providerId: id, model: config.model } : null,
  };
}

function validateWritableSettings(
  settings: ModelSettingsConfig,
  previous: ModelSettingsConfig,
): void {
  const providerIds = new Set<string>();
  for (const [index, provider] of settings.providers.entries()) {
    modelServiceURL.parse(provider.baseURL);
    if (providerIds.has(provider.id)) throw new Error('服务商编号不能重复');
    providerIds.add(provider.id);
    if (provider.structuredOutput !== undefined && !supportsChatStructuredOutput(provider))
      protocolIssue(
        ['providers', index, 'structuredOutput'],
        '结构化输出方式仅适用于 Chat Completions 模型',
      );
    const previousProvider = previous.providers.find((item) => item.id === provider.id);
    const ids = new Set<string>();
    for (const [modelIndex, model] of provider.models.entries()) {
      if (ids.has(model.id)) throw new Error('同一服务商内不能重复添加相同模型');
      if (new Set(model.capabilities).size !== model.capabilities.length)
        throw new Error('模型能力不能重复');
      ids.add(model.id);
      const issue = modelProtocolIssue(provider, model);
      if (!issue) continue;
      // Older versions accepted mismatched inherited models. Keep those readable and leave
      // unrelated edits possible, while requiring a compatible choice when the model changes.
      const old = previousProvider?.models.find((item) => item.id === model.id);
      if (
        issue.field === 'capabilities' &&
        old &&
        old.protocol === undefined &&
        model.protocol === undefined &&
        previousProvider?.protocol === effectiveModelProtocol(provider, model) &&
        old.capabilities.length === model.capabilities.length &&
        old.capabilities.every((capability) => model.capabilities.includes(capability))
      )
        continue;
      protocolIssue(['providers', index, 'models', modelIndex, issue.field], issue.message);
    }
  }
  modelServiceURL.parse(settings.documentParser.baseURL);
}

function protocolIssue(path: (string | number)[], message: string): never {
  throw new z.ZodError([{ code: 'custom', path, message }]);
}

function backupLegacy(dir: string, bytes: Buffer): void {
  const temp = join(dir, '.secrets.v1-' + randomUUID() + '.tmp');
  const backup = join(dir, 'secrets.v1.json');
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temp, 'wx', 0o600);
    restrictFilePermissions(descriptor, 0o600);
    writeFileSync(descriptor, bytes);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    try {
      linkSync(temp, backup);
    } catch (error) {
      if (!isErrno(error, 'EEXIST') || !isRegularFile(backup)) throw error;
    }
  } catch {
    throw new Error('旧模型配置备份失败，未修改原配置');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      unlinkSync(temp);
    } catch {}
  }
}

function atomicWrite(
  dir: string,
  filename: string,
  contents: string,
  rename: ModelSettingsFileOperations['rename'] = renameSync,
): void {
  const path = join(dir, filename);
  const temp = join(dir, '.secrets-' + randomUUID() + '.tmp');
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temp, 'wx', 0o600);
    restrictFilePermissions(descriptor, 0o600);
    writeFileSync(descriptor, contents, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    rename(temp, path);
  } catch {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      unlinkSync(temp);
    } catch {}
    throw new Error('保存模型配置失败；原配置文件保持不变');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isErrno(error: unknown, code: string): boolean {
  return isRecord(error) && error.code === code;
}
function isRegularFile(file: string): boolean {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}
