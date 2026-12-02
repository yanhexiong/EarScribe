import type { ModelSettingsConfig, ModelProviderRecord } from '@listening/contracts';
import { readModelSettings, saveModelSettings } from '@listening/runtime';

export interface TestModelConnection {
  baseURL?: string;
  model?: string;
  apiKey?: string;
}

export interface TestModelConnections {
  text?: TestModelConnection;
  speech?: TestModelConnection;
  ocr?: TestModelConnection;
}

/** Configures isolated tests through the same v2 model settings API as the application. */
export function configureTestModels(dir: string, connections: TestModelConnections): void {
  const settings = readModelSettings(dir);
  if (connections.text) configureText(settings, connections.text);
  if (connections.speech) configureSpeech(settings, connections.speech);
  if (connections.ocr)
    settings.documentParser = {
      ...settings.documentParser,
      ...connections.ocr,
    };
  saveModelSettings(dir, settings);
}

function configureText(settings: ModelSettingsConfig, patch: TestModelConnection): void {
  const existing = settings.providers.find((provider) => provider.id === 'test-text');
  const provider = upsertProvider(settings, 'test-text', 'Fixture text model', 'openai-chat', {
    baseURL: patch.baseURL ?? existing?.baseURL ?? 'https://api.openai.com/v1',
    model: patch.model ?? existing?.models[0]?.id ?? 'fixture-text',
    apiKey: patch.apiKey ?? existing?.apiKey ?? 'fixture-text-key',
    capability: 'text',
    additionalCapabilities: ['vision'],
  });
  const selection = { providerId: provider.id, model: provider.models[0]!.id };
  settings.features.defaultText = selection;
  for (const feature of ['translation', 'cloze', 'summary', 'subtitleVision'] as const)
    settings.features[feature] = null;
}

function configureSpeech(settings: ModelSettingsConfig, patch: TestModelConnection): void {
  const existing = settings.providers.find((provider) => provider.id === 'test-speech');
  const provider = upsertProvider(settings, 'test-speech', 'Fixture speech model', 'openai-audio', {
    baseURL: patch.baseURL ?? existing?.baseURL ?? 'https://api.openai.com/v1',
    model: patch.model ?? existing?.models[0]?.id ?? 'fixture-speech',
    apiKey: patch.apiKey ?? existing?.apiKey ?? 'fixture-speech-key',
    capability: 'speech',
  });
  settings.features.speech = { providerId: provider.id, model: provider.models[0]!.id };
}

function upsertProvider(
  settings: ModelSettingsConfig,
  id: string,
  name: string,
  protocol: ModelProviderRecord['protocol'],
  input: {
    baseURL: string;
    model: string;
    apiKey: string;
    capability: ModelProviderRecord['models'][number]['capabilities'][number];
    additionalCapabilities?: ModelProviderRecord['models'][number]['capabilities'];
  },
): ModelProviderRecord {
  const existing = settings.providers.find((provider) => provider.id === id);
  const provider: ModelProviderRecord = {
    id,
    name,
    protocol,
    baseURL: input.baseURL,
    apiKey: input.apiKey,
    ...(protocol === 'openai-chat' ? { structuredOutput: 'json_schema' } : {}),
    models: [
      {
        id: input.model,
        capabilities: [...new Set([input.capability, ...(input.additionalCapabilities ?? [])])],
      },
    ],
  };
  settings.providers = existing
    ? settings.providers.map((item) => (item.id === id ? provider : item))
    : [...settings.providers, provider];
  return provider;
}
