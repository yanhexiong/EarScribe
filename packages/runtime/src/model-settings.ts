import {
  acceptsKeylessChat,
  effectiveModelProtocol,
  effectiveModelStructuredOutput,
  modelSupportsCapability,
} from '@listening/contracts';
import type {
  ModelFeatureKey,
  ModelFeatureSelection,
  ModelProviderCapability,
  ModelProviderProtocol,
  ModelProviderRecord,
  ModelSettingsConfig,
  ModelSettingsView,
} from '@listening/contracts';
import {
  createOpenAICompatibleSpeechProvider,
  createOpenAICompatibleTtsProvider,
  createTextProvider,
  ProviderError,
  type ConfiguredTextProviderConfig,
  type SpeechProvider,
  type TextProvider,
  type TtsProvider,
} from '@listening/providers';
import {
  modelSettingsSchema,
  persistModelSettings,
  readModelSettingsFile,
  parseModelSettingsValue,
  defaultModelSettings,
  type SettingsRead,
} from './model-settings-persistence.js';

export type {
  ModelFeatureKey,
  ModelProviderCapability,
  ModelProviderProtocol,
  ModelSettingsConfig,
};
export { defaultModelSettings, parseModelSettingsValue };

const featureLabels: Record<ModelFeatureKey, string> = {
  defaultText: '默认文字模型',
  translation: '句子翻译',
  cloze: 'AI 挖空',
  summary: '学习总结',
  subtitleVision: '画面字幕识别',
  speech: '云端语音转写',
  tts: '云端语音合成',
};
export interface LegacyProviderValue {
  baseURL: string;
  model: string;
  apiKey: string;
  protocol?: ModelProviderProtocol;
  structuredOutput?: 'json_schema' | 'json_object' | 'prompt';
}
export interface ResolvedFeatureModelBase {
  feature: ModelFeatureKey;
  providerId: string;
  providerName: string;
  protocol: ModelProviderProtocol;
  baseURL: string;
  model: string;
  apiKey: string;
  structuredOutput: 'json_schema' | 'json_object' | 'prompt' | null;
  legacyConfig: LegacyProviderValue;
}
export interface ResolvedTextFeatureModel extends ResolvedFeatureModelBase {
  kind: 'text';
  structuredOutput: 'json_schema' | 'json_object' | 'prompt';
  providerConfig: ConfiguredTextProviderConfig;
  textProvider: TextProvider;
}
export interface ResolvedSpeechFeatureModel extends ResolvedFeatureModelBase {
  kind: 'speech';
  structuredOutput: null;
  providerConfig: null;
  speechProvider: SpeechProvider;
}
export interface ResolvedTtsFeatureModel extends ResolvedFeatureModelBase {
  kind: 'tts';
  voice: string | null;
  structuredOutput: null;
  providerConfig: null;
  ttsProvider: TtsProvider;
}
export interface ModelFeatureStatus {
  feature: ModelFeatureKey;
  configured: boolean;
  model: string | null;
  reason: string | null;
  providerId: string | null;
  providerName: string | null;
  protocol: ModelProviderProtocol | null;
  inherited: boolean;
  off: boolean;
}
export interface ModelFeatureReference {
  feature: ModelFeatureKey;
  label: string;
  inherited: boolean;
}

export type ModelFeatureReferenceKind = 'provider' | 'model';

export class ModelFeatureAssignmentError extends Error {
  constructor(
    readonly referenceKind: ModelFeatureReferenceKind,
    readonly references: ModelFeatureReference[],
  ) {
    super(referenceKind === 'provider' ? '服务商仍被功能使用' : '模型仍被功能使用');
    this.name = 'ModelFeatureAssignmentError';
  }
}

/** Reads v1 into v2 in memory. Never creates, changes, or chmods a file. */
export function readModelSettings(dir: string): ModelSettingsConfig {
  return readState(dir).settings;
}

export function resolveFeatureModel(dir: string, feature: 'speech'): ResolvedSpeechFeatureModel;
export function resolveFeatureModel(dir: string, feature: 'tts'): ResolvedTtsFeatureModel;
export function resolveFeatureModel(
  dir: string,
  feature: Exclude<ModelFeatureKey, 'speech' | 'tts'>,
): ResolvedTextFeatureModel;
export function resolveFeatureModel(
  dir: string,
  feature: ModelFeatureKey,
): ResolvedTextFeatureModel | ResolvedSpeechFeatureModel | ResolvedTtsFeatureModel {
  const settings = readModelSettings(dir);
  const status = featureStatus(settings, feature);
  if (!status.configured)
    throw new ProviderError('configuration', status.reason ?? featureLabels[feature] + '未配置');
  const { selection } = effectiveAssignment(settings, feature);
  if (!selection)
    throw new ProviderError('configuration', status.reason ?? featureLabels[feature] + '未配置');
  const provider = settings.providers.find((item) => item.id === selection.providerId)!;
  const model = provider.models.find((item) => item.id === selection.model)!;
  const protocol = effectiveModelProtocol(provider, model);
  const secrets = allSecrets(settings);
  const structuredOutput =
    protocol === 'openai-chat' ? effectiveModelStructuredOutput(provider, model) : null;
  const legacyConfig: LegacyProviderValue = {
    baseURL: provider.baseURL,
    apiKey: provider.apiKey,
    model: model.id,
    protocol,
    ...(structuredOutput ? { structuredOutput } : {}),
  };
  const common: ResolvedFeatureModelBase = {
    feature,
    providerId: provider.id,
    providerName: scrub(provider.name, secrets),
    protocol,
    baseURL: scrub(provider.baseURL, secrets),
    model: scrub(model.id, secrets),
    apiKey: provider.apiKey,
    structuredOutput: null,
    legacyConfig,
  };
  if (feature === 'speech')
    return {
      ...common,
      kind: 'speech',
      structuredOutput: null,
      providerConfig: null,
      speechProvider: createOpenAICompatibleSpeechProvider({
        baseUrl: provider.baseURL,
        apiKey: provider.apiKey,
        model: model.id,
      }),
    };
  if (feature === 'tts')
    return {
      ...common,
      kind: 'tts',
      voice: model.voice ?? null,
      structuredOutput: null,
      providerConfig: null,
      ttsProvider: createOpenAICompatibleTtsProvider({
        baseUrl: provider.baseURL,
        apiKey: provider.apiKey,
        model: model.id,
        voice: model.voice,
      }),
    };
  const providerConfig: ConfiguredTextProviderConfig = {
    baseUrl: provider.baseURL,
    apiKey: provider.apiKey,
    model: model.id,
    protocol: asTextProtocol(protocol, feature),
    structuredOutput: structuredOutput ?? 'json_schema',
  };
  return {
    ...common,
    kind: 'text',
    structuredOutput: providerConfig.structuredOutput,
    providerConfig,
    textProvider: createTextProvider(providerConfig),
  };
}

/** Key-free status for settings/UI checks; it constructs no provider. */
export function featureModelStatus(dir: string, feature: ModelFeatureKey): ModelFeatureStatus {
  const settings = readModelSettings(dir);
  return redactTree(featureStatus(settings, feature), allSecrets(settings));
}

/** Complete v2 settings projection with API keys omitted and any echoed key substring redacted. */
export function getModelSettingsView(dir: string): ModelSettingsView {
  const settings = readModelSettings(dir);
  const secrets = allSecrets(settings);
  const providers = settings.providers.map(({ apiKey, ...provider }) => ({
    ...provider,
    keyConfigured: apiKey.length > 0,
  }));
  const resolvedFeatures = Object.fromEntries(
    (Object.keys(featureLabels) as ModelFeatureKey[]).map((feature) => {
      const status = featureStatus(settings, feature);
      return [
        feature,
        {
          assigned: settings.features[feature],
          inherited: status.inherited,
          off: status.off,
          available: status.configured,
          providerId: status.providerId,
          providerName: status.providerName,
          protocol: status.protocol,
          model: status.model,
          reason: status.reason,
        },
      ];
    }),
  ) as ModelSettingsView['resolvedFeatures'];
  const { apiKey, ...documentParser } = settings.documentParser;
  return redactTree(
    {
      version: 2 as const,
      providers,
      features: settings.features,
      resolvedFeatures,
      documentParser: {
        ...documentParser,
        keyConfigured: Boolean(apiKey),
        configured: Boolean(apiKey && documentParser.model),
      },
    },
    secrets,
  );
}

/** Atomically writes v2. The first v1 conversion backs up the source bytes without replacing an existing backup. */
export function saveModelSettings(dir: string, input: ModelSettingsConfig): ModelSettingsConfig {
  const previous = readState(dir);
  const settings = modelSettingsSchema.parse(input);
  persistModelSettings(dir, settings, previous);
  return settings;
}

/** Reports configured references and null aliases that currently inherit defaultText. */
export function modelFeatureReferences(
  settings: ModelSettingsConfig,
  providerId: string,
  modelId?: string,
): ModelFeatureReference[] {
  const defaultText =
    settings.features.defaultText === 'off' ? null : settings.features.defaultText;
  return (Object.keys(featureLabels) as ModelFeatureKey[]).flatMap((feature) => {
    const assigned = settings.features[feature];
    const inherited = inheritsDefaultText(feature) && assigned === null;
    if (assigned === 'off') return [];
    const resolved = inherited ? defaultText : assigned;
    if (
      !resolved ||
      resolved.providerId !== providerId ||
      (modelId !== undefined && resolved.model !== modelId)
    )
      return [];
    return [{ feature, label: featureLabels[feature], inherited }];
  });
}

/** Validates only reference integrity before an atomic PUT /settings/features. */
export function validateModelFeatureAssignments(settings: ModelSettingsConfig): void {
  const normalized = normalizeDisabledBaseFeatures(settings);
  for (const feature of Object.keys(featureLabels) as ModelFeatureKey[]) {
    const assigned = normalized.features[feature];
    if (assigned === 'off') continue;
    const selection = assigned;
    if (!selection) continue;
    const provider = normalized.providers.find(
      (candidate) => candidate.id === selection.providerId,
    );
    if (!provider)
      throw new ModelFeatureAssignmentError(
        'provider',
        modelFeatureReferences(normalized, selection.providerId),
      );
    const model = provider.models.find((candidate) => candidate.id === selection.model);
    if (!model)
      throw new ModelFeatureAssignmentError(
        'model',
        modelFeatureReferences(normalized, selection.providerId, selection.model),
      );
  }
}

function normalizeDisabledBaseFeatures(settings: ModelSettingsConfig): ModelSettingsConfig {
  if (
    settings.features.defaultText !== 'off' &&
    settings.features.speech !== 'off' &&
    settings.features.tts !== 'off'
  )
    return settings;
  return {
    ...settings,
    features: {
      ...settings.features,
      defaultText: settings.features.defaultText === 'off' ? null : settings.features.defaultText,
      speech: settings.features.speech === 'off' ? null : settings.features.speech,
      tts: settings.features.tts === 'off' ? null : settings.features.tts,
    },
  };
}

function allSecrets(settings: ModelSettingsConfig): string[] {
  return settings.providers
    .map((provider) => provider.apiKey)
    .concat(settings.documentParser.apiKey);
}

function readState(dir: string): SettingsRead {
  return readModelSettingsFile(dir);
}

function featureStatus(
  settings: ModelSettingsConfig,
  feature: ModelFeatureKey,
): ModelFeatureStatus {
  const assignment = settings.features[feature];
  if (assignment === 'off')
    return status(false, feature, null, null, null, false, featureLabels[feature] + '未启用', true);
  const { selection, inherited } = effectiveAssignment(settings, feature);
  const secrets = settings.providers
    .map((candidate) => candidate.apiKey)
    .concat(settings.documentParser.apiKey);
  if (!selection)
    return status(
      false,
      feature,
      null,
      null,
      null,
      inherited,
      featureLabels[feature] + '未配置；请在设置中分配模型',
    );
  const provider = settings.providers.find((candidate) => candidate.id === selection.providerId);
  if (!provider)
    return status(
      false,
      feature,
      scrub(selection.model, secrets),
      null,
      null,
      inherited,
      featureLabels[feature] + '引用的服务商不存在',
    );
  const model = provider.models.find((candidate) => candidate.id === selection.model);
  if (!model)
    return status(
      false,
      feature,
      scrub(selection.model, secrets),
      provider,
      null,
      inherited,
      featureLabels[feature] + '引用的模型不存在',
    );
  const protocol = effectiveModelProtocol(provider, model);
  if (
    !provider.apiKey &&
    !(
      (protocol === 'openai-chat' || protocol === 'openai-speech') &&
      acceptsKeylessChat(provider.baseURL)
    )
  )
    return status(
      false,
      feature,
      scrub(model.id, secrets),
      provider,
      protocol,
      inherited,
      featureLabels[feature] + '使用的服务商尚未配置密钥',
    );
  const required =
    feature === 'speech' || feature === 'tts'
      ? feature
      : feature === 'subtitleVision'
        ? 'vision'
        : 'text';
  if (!model.capabilities.includes(required))
    return status(
      false,
      feature,
      scrub(model.id, secrets),
      provider,
      protocol,
      inherited,
      featureLabels[feature] + '所选模型未声明' + capabilityName(required) + '能力',
    );
  if (feature === 'speech' && protocol !== 'openai-audio')
    return status(
      false,
      feature,
      scrub(model.id, secrets),
      provider,
      protocol,
      inherited,
      '云端语音转写只支持 OpenAI Audio 协议',
    );
  if (feature === 'tts' && !modelSupportsCapability(provider, model, 'tts'))
    return status(
      false,
      feature,
      scrub(model.id, secrets),
      provider,
      protocol,
      inherited,
      '云端语音合成只支持 OpenAI Speech 协议',
    );
  if (feature !== 'speech' && protocol === 'openai-audio')
    return status(
      false,
      feature,
      scrub(model.id, secrets),
      provider,
      protocol,
      inherited,
      featureLabels[feature] + '不能使用语音转写协议',
    );
  if (feature !== 'tts' && protocol === 'openai-speech')
    return status(
      false,
      feature,
      scrub(model.id, secrets),
      provider,
      protocol,
      inherited,
      featureLabels[feature] + '不能使用语音合成协议',
    );
  return status(true, feature, scrub(model.id, secrets), provider, protocol, inherited, null);
}

function status(
  configured: boolean,
  feature: ModelFeatureKey,
  model: string | null,
  provider: ModelProviderRecord | null,
  protocol: ModelProviderProtocol | null,
  inherited: boolean,
  reason: string | null,
  off = false,
): ModelFeatureStatus {
  return {
    feature,
    configured,
    model,
    reason,
    providerId: provider?.id ?? null,
    providerName: provider ? scrub(provider.name, [provider.apiKey]) : null,
    protocol: protocol ?? provider?.protocol ?? null,
    inherited,
    off,
  };
}

function effectiveAssignment(
  settings: ModelSettingsConfig,
  feature: ModelFeatureKey,
): {
  selection: ModelFeatureSelection | null;
  inherited: boolean;
} {
  const assigned = settings.features[feature];
  if (assigned === 'off') return { selection: null, inherited: false };
  const inherited = inheritsDefaultText(feature) && assigned === null;
  const defaultText = settings.features.defaultText;
  return {
    selection: inherited ? (defaultText === 'off' ? null : defaultText) : assigned,
    inherited,
  };
}

function inheritsDefaultText(feature: ModelFeatureKey): boolean {
  return feature !== 'defaultText' && feature !== 'speech' && feature !== 'tts';
}

function scrub(value: string, secrets: readonly string[]): string {
  if (secrets.some((secret) => secret.length > 0 && value.includes(secret))) return '[已隐藏]';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return value;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/u, '');
  } catch {
    return value;
  }
}

function redactTree<T>(value: T, secrets: readonly string[]): T {
  if (typeof value === 'string') return scrub(value, secrets) as T;
  if (Array.isArray(value)) return value.map((item) => redactTree(item, secrets)) as T;
  if (isRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactTree(item, secrets)]),
    ) as T;
  return value;
}

function asTextProtocol(
  protocol: ModelProviderProtocol,
  feature: ModelFeatureKey,
): ConfiguredTextProviderConfig['protocol'] {
  if (protocol === 'openai-audio' || protocol === 'openai-speech')
    throw new ProviderError(
      'unsupported_capability',
      featureLabels[feature] + '需要文字或图片模型',
    );
  return protocol;
}

function capabilityName(capability: ModelProviderCapability): string {
  return { vision: '图片', speech: '语音', text: '文字', tts: '语音合成' }[capability];
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
