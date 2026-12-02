export const MODEL_PROVIDER_PROTOCOLS = [
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
  'openai-audio',
  'openai-speech',
] as const;

export type ModelProviderProtocol = (typeof MODEL_PROVIDER_PROTOCOLS)[number];
export type ModelProviderCapability = 'text' | 'vision' | 'speech' | 'tts';
export type ModelStructuredOutput = 'json_schema' | 'json_object' | 'prompt';

export function acceptsKeylessChat(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export interface ModelRecord {
  id: string;
  label?: string;
  protocol?: ModelProviderProtocol;
  structuredOutput?: ModelStructuredOutput;
  voice?: string;
  capabilities: ModelProviderCapability[];
}

export interface ModelProviderRecord {
  id: string;
  name: string;
  /** Default for model discovery and models without a protocol override. */
  protocol: ModelProviderProtocol;
  baseURL: string;
  apiKey: string;
  structuredOutput?: ModelStructuredOutput;
  models: ModelRecord[];
}

export function effectiveModelProtocol(
  provider: Pick<ModelProviderRecord, 'protocol'>,
  model: Pick<ModelRecord, 'protocol'>,
): ModelProviderProtocol {
  return model.protocol ?? provider.protocol;
}

export function effectiveModelStructuredOutput(
  provider: Pick<ModelProviderRecord, 'protocol' | 'structuredOutput'>,
  model: Pick<ModelRecord, 'protocol' | 'structuredOutput'>,
): ModelStructuredOutput {
  return effectiveModelProtocol(provider, model) === 'openai-chat'
    ? (model.structuredOutput ?? provider.structuredOutput ?? 'json_schema')
    : 'json_schema';
}

const speechCapabilities = ['speech'] as const;
const ttsCapabilities = ['tts'] as const;
const dialogueCapabilities = ['text', 'vision'] as const;

export function protocolCapabilities(
  protocol: ModelProviderProtocol,
): readonly ModelProviderCapability[] {
  if (protocol === 'openai-audio') return speechCapabilities;
  if (protocol === 'openai-speech') return ttsCapabilities;
  return dialogueCapabilities;
}

export function modelSupportsCapability(
  provider: Pick<ModelProviderRecord, 'protocol'>,
  model: ModelRecord,
  capability: ModelProviderCapability,
): boolean {
  return (
    model.capabilities.includes(capability) &&
    protocolCapabilities(effectiveModelProtocol(provider, model)).includes(capability)
  );
}

export function supportsChatStructuredOutput(
  provider: Pick<ModelProviderRecord, 'protocol' | 'models'>,
): boolean {
  return (
    provider.protocol === 'openai-chat' ||
    provider.models.some((model) => model.protocol === 'openai-chat')
  );
}

export function modelProtocolIssue(
  provider: Pick<ModelProviderRecord, 'protocol'>,
  model: ModelRecord,
) {
  const protocol = effectiveModelProtocol(provider, model);
  if (model.structuredOutput !== undefined && protocol !== 'openai-chat')
    return {
      field: 'structuredOutput' as const,
      message: '结构化输出方式仅适用于 Chat Completions 模型',
    };
  if (model.voice !== undefined && model.voice !== '' && protocol !== 'openai-speech')
    return { field: 'voice' as const, message: '音色仅适用于语音合成 (TTS) 模型' };
  if (model.capabilities.some((capability) => !protocolCapabilities(protocol).includes(capability)))
    return {
      field: 'capabilities' as const,
      message: '模型能力与所选传输协议不兼容',
    };
}

const modelProviderOperations: Record<ModelProviderProtocol, string> = {
  'openai-chat': '/chat/completions',
  'openai-responses': '/responses',
  'anthropic-messages': '/messages',
  'openai-audio': '/audio/transcriptions',
  'openai-speech': '/audio/speech',
};

/** Accepts an API base or a legacy URL ending in one of the operations. */
export function modelProviderEndpoint(
  baseURL: string | URL,
  protocol: ModelProviderProtocol,
  operation: 'request' | 'models' = 'request',
): string {
  const url = new URL(baseURL);
  let prefix = url.pathname
    .replace(/\/+$/u, '')
    .replace(
      /\/(?:chat\/completions|responses|audio\/transcriptions|audio\/speech|messages|models)$/u,
      '',
    );
  if (protocol === 'anthropic-messages' && !prefix.endsWith('/v1')) prefix += '/v1';
  url.pathname = prefix + (operation === 'models' ? '/models' : modelProviderOperations[protocol]);
  url.search = '';
  url.hash = '';
  return url.toString();
}

export type FetchedModelCategory =
  | 'text'
  | 'multimodal'
  | 'asr'
  | 'tts'
  | 'embedding'
  | 'rerank'
  | 'image_gen'
  | 'video_gen'
  | 'unknown';
export type FetchedModelReason =
  'catalog_metadata' | 'model_id' | 'needs_review' | 'specialized_endpoint';

export interface FetchedModelRecord extends Omit<ModelRecord, 'structuredOutput'> {
  category: FetchedModelCategory;
  supported: boolean;
  reason?: FetchedModelReason;
  inferred: boolean;
}

export type ModelFeatureKey =
  'defaultText' | 'translation' | 'cloze' | 'summary' | 'subtitleVision' | 'speech' | 'tts';

export interface ModelFeatureSelection {
  providerId: string;
  model: string;
}

/** Inheritable features use null to follow defaultText and off to disable themselves. */
export type ModelFeatureAssignment = ModelFeatureSelection | null | 'off';

export interface ModelDocumentParserConfig {
  baseURL: string;
  model: string;
  apiKey: string;
}

export interface ModelSettingsConfig {
  version: 2;
  providers: ModelProviderRecord[];
  features: Record<ModelFeatureKey, ModelFeatureAssignment>;
  documentParser: ModelDocumentParserConfig;
}

export interface PublicModelProviderRecord extends Omit<ModelProviderRecord, 'apiKey'> {
  keyConfigured: boolean;
}

export interface PublicDocumentParserConfig extends Omit<ModelDocumentParserConfig, 'apiKey'> {
  keyConfigured: boolean;
  configured: boolean;
}

export interface ModelFeatureStatus {
  assigned: ModelFeatureAssignment;
  inherited: boolean;
  off: boolean;
  available: boolean;
  providerId: string | null;
  providerName: string | null;
  protocol: ModelProviderProtocol | null;
  model: string | null;
  reason: string | null;
}

export interface ModelSettingsView {
  version: 2;
  providers: PublicModelProviderRecord[];
  features: Record<ModelFeatureKey, ModelFeatureAssignment>;
  resolvedFeatures: Record<ModelFeatureKey, ModelFeatureStatus>;
  documentParser: PublicDocumentParserConfig;
}

export interface ModelProviderTemplate {
  version: 1;
  providers: Omit<ModelProviderRecord, 'apiKey'>[];
  features: Record<ModelFeatureKey, ModelFeatureAssignment>;
}
