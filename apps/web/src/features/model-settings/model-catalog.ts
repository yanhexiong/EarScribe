import {
  modelProviderEndpoint,
  modelSupportsCapability,
  type ModelFeatureAssignment,
  type ModelFeatureKey,
  type ModelProviderCapability,
  type ModelProviderProtocol,
  type ModelStructuredOutput,
  type PublicModelProviderRecord,
} from '@listening/contracts';

export interface ProtocolInfo {
  id: ModelProviderProtocol;
  name: string;
  summary: string;
}

export const PROTOCOLS: readonly ProtocolInfo[] = [
  {
    id: 'openai-chat',
    name: 'Chat Completions',
    summary: '兼容最广：DeepSeek、通义、OpenRouter、vLLM、Ollama 等',
  },
  {
    id: 'openai-responses',
    name: 'Responses',
    summary: 'OpenAI 官方，以及支持 Responses 的网关',
  },
  {
    id: 'anthropic-messages',
    name: 'Messages',
    summary: 'Anthropic 官方，以及兼容 Messages 的网关',
  },
  {
    id: 'openai-audio',
    name: 'Audio Transcriptions',
    summary: 'Whisper 类的 Audio Transcriptions 接口',
  },
  {
    id: 'openai-speech',
    name: 'Audio Speech (TTS)',
    summary: 'OpenAI / 硅基流动等 /audio/speech 语音合成接口',
  },
];

export function protocolInfo(id: ModelProviderProtocol): ProtocolInfo {
  return PROTOCOLS.find((protocol) => protocol.id === id) ?? PROTOCOLS[0]!;
}

export const protocolShortNames: Record<ModelProviderProtocol, string> = {
  'openai-chat': 'Chat',
  'openai-responses': 'Responses',
  'anthropic-messages': 'Messages',
  'openai-audio': 'Audio',
  'openai-speech': 'Speech',
};

export const protocolChoices = {
  'openai-chat': ['Chat Completions', 'Chat Completions'],
  'openai-responses': ['Responses', 'Responses'],
  'anthropic-messages': ['Messages', 'Messages'],
  'openai-audio': [
    '语音转写 · Audio (/audio/transcriptions)',
    'Transcription · Audio (/audio/transcriptions)',
  ],
  'openai-speech': ['语音合成 · Speech (/audio/speech)', 'Text-to-speech · Speech (/audio/speech)'],
} as const satisfies Record<ModelProviderProtocol, readonly [string, string]>;

export const CAPABILITY_LABELS: Record<ModelProviderCapability, string> = {
  text: '文字',
  vision: '图片',
  speech: '语音',
  tts: '语音合成',
};

export const STRUCTURED_OUTPUT_OPTIONS: readonly {
  id: ModelStructuredOutput;
  name: string;
  hint: string;
}[] = [
  {
    id: 'json_schema',
    name: '严格 JSON Schema（推荐）',
    hint: '服务商按结构返回。报错“不支持 json_schema”时改用 JSON 模式。',
  },
  {
    id: 'json_object',
    name: 'JSON 模式',
    hint: '只保证返回 JSON，结构由本机校验。',
  },
  {
    id: 'prompt',
    name: '只靠提示词',
    hint: '服务商两种模式都不支持时使用，失败率较高。',
  },
];

export interface FeatureInfo {
  key: ModelFeatureKey;
  name: string;
  summary: string;
  capability: ModelProviderCapability;
  /** Unset features fall back to the default text model. */
  followsDefault: boolean;
}

export const FEATURES: readonly FeatureInfo[] = [
  {
    key: 'defaultText',
    name: '默认文字模型',
    summary: '下面没有单独选择的文字功能都用它',
    capability: 'text',
    followsDefault: false,
  },
  {
    key: 'translation',
    name: '句子翻译',
    summary: '文稿翻译，以及导出时补译文',
    capability: 'text',
    followsDefault: true,
  },
  {
    key: 'cloze',
    name: 'AI 挖空',
    summary: '按语义挑选要挖空的词',
    capability: 'text',
    followsDefault: true,
  },
  {
    key: 'summary',
    name: '学习总结',
    summary: '提交后归纳错误原因',
    capability: 'text',
    followsDefault: true,
  },
  {
    key: 'subtitleVision',
    name: '画面字幕识别',
    summary: 'API 模式读取视频里的字幕，需要能看图的模型',
    capability: 'vision',
    followsDefault: true,
  },
  {
    key: 'speech',
    name: '云端语音转写',
    summary: '从音频生成文字和时间戳',
    capability: 'speech',
    followsDefault: false,
  },
  {
    key: 'tts',
    name: '云端语音合成',
    summary: '为无音频材料生成朗读音频，以及词句发音朗读',
    capability: 'tts',
    followsDefault: false,
  },
];

export function requestEndpoint(protocol: ModelProviderProtocol, baseURL: string): string | null {
  let url: URL;
  try {
    url = new URL(baseURL.trim());
  } catch {
    return null;
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  return modelProviderEndpoint(url, protocol);
}

export interface ModelOption {
  value: string;
  providerId: string;
  model: string;
  label: string;
}

export interface ModelOptionGroup {
  providerId: string;
  providerName: string;
  options: ModelOption[];
}

export function optionValue(providerId: string, model: string): string {
  return JSON.stringify([providerId, model]);
}

/** Select value for "不使用"; model options are JSON arrays, so it cannot collide. */
export const OFF_OPTION = 'off';

export function assignmentValue(assigned: ModelFeatureAssignment): string {
  if (assigned === 'off') return OFF_OPTION;
  return assigned ? optionValue(assigned.providerId, assigned.model) : '';
}

export function parseAssignmentValue(value: string): ModelFeatureAssignment {
  return value === OFF_OPTION ? 'off' : parseOptionValue(value);
}

export function parseOptionValue(value: string): { providerId: string; model: string } | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    )
      return { providerId: parsed[0], model: parsed[1] };
  } catch {}
  return null;
}

/** Models usable for a feature: right capability and a protocol that can serve it. */
export function featureOptions(
  providers: readonly PublicModelProviderRecord[],
  capability: ModelProviderCapability,
): ModelOptionGroup[] {
  return providers.flatMap((provider) => {
    const options = provider.models
      .filter((model) => modelSupportsCapability(provider, model, capability))
      .map((model) => ({
        value: optionValue(provider.id, model.id),
        providerId: provider.id,
        model: model.id,
        label: model.label || model.id,
      }));
    return options.length
      ? [{ providerId: provider.id, providerName: provider.name, options }]
      : [];
  });
}
