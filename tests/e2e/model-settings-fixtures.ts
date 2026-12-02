import type { Page, Route } from '@playwright/test';
import { effectiveModelProtocol, modelSupportsCapability } from '@listening/contracts';
import type {
  ModelFeatureAssignment,
  ModelFeatureKey,
  ModelProviderRecord,
  ModelSettingsView,
} from '@listening/contracts';

const FEATURE_LABELS: Record<ModelFeatureKey, string> = {
  defaultText: '默认文字模型',
  translation: '句子翻译',
  cloze: 'AI 挖空',
  summary: '学习总结',
  subtitleVision: '画面字幕识别',
  speech: '云端语音转写',
  tts: '云端语音合成',
};

const FEATURE_KEYS: ModelFeatureKey[] = [
  'defaultText',
  'translation',
  'cloze',
  'summary',
  'subtitleVision',
  'speech',
  'tts',
];

export interface ModelSettingsMock {
  providers: ModelProviderRecord[];
  features: Record<ModelFeatureKey, ModelFeatureAssignment>;
  requests: { method: string; path: string; body: unknown }[];
  /** Features returned as a 409 when this provider is deleted. */
  deleteConflicts: Record<string, { label: string; inherited?: boolean }[]>;
}

export function modelSettingsMock(
  providers: ModelProviderRecord[] = [],
  features: Partial<Record<ModelFeatureKey, ModelFeatureAssignment>> = {},
): ModelSettingsMock {
  return {
    providers,
    features: Object.fromEntries(
      FEATURE_KEYS.map((key) => [key, features[key] ?? null]),
    ) as ModelSettingsMock['features'],
    requests: [],
    deleteConflicts: {},
  };
}

/** A key-free view, resolved the way the server does it (simplified: key + capability). */
export function viewOf(state: ModelSettingsMock): ModelSettingsView {
  const resolved = Object.fromEntries(
    FEATURE_KEYS.map((key) => {
      const assigned = state.features[key];
      const inherited =
        key !== 'defaultText' && key !== 'speech' && key !== 'tts' && assigned === null;
      const effective = inherited ? state.features.defaultText : assigned;
      const selection = effective === 'off' ? null : effective;
      const provider = state.providers.find((item) => item.id === selection?.providerId);
      const model = provider?.models.find((item) => item.id === selection?.model);
      const need =
        key === 'speech' || key === 'tts' ? key : key === 'subtitleVision' ? 'vision' : 'text';
      const off = assigned === 'off';
      const reason = off
        ? FEATURE_LABELS[key] + '未启用'
        : !selection
          ? '未配置；请在设置中分配模型'
          : !provider?.apiKey
            ? '使用的服务商尚未配置密钥'
            : !model || !modelSupportsCapability(provider, model, need)
              ? '所选模型未声明图片能力'
              : null;
      return [
        key,
        {
          assigned,
          inherited,
          off,
          available: reason === null,
          providerId: provider?.id ?? null,
          providerName: provider?.name ?? null,
          protocol: provider && model ? effectiveModelProtocol(provider, model) : null,
          model: selection?.model ?? null,
          reason,
        },
      ];
    }),
  ) as ModelSettingsView['resolvedFeatures'];
  return {
    version: 2,
    providers: state.providers.map(({ apiKey, ...provider }) => ({
      ...provider,
      keyConfigured: apiKey.length > 0,
    })),
    features: state.features,
    resolvedFeatures: resolved,
    documentParser: {
      baseURL: 'https://mineru.net/api/v4',
      model: 'vlm',
      keyConfigured: false,
      configured: false,
    },
  };
}

async function respond(route: Route, state: ModelSettingsMock) {
  await route.fulfill({ json: { data: viewOf(state) } });
}

/** Serves the model settings API from in-memory state and records every write. */
export async function routeModelSettings(page: Page, state: ModelSettingsMock) {
  let seed = state.providers.length;
  await page.route('**/api/v1/settings/models', (route) => respond(route, state));
  await page.route('**/api/v1/settings/features', async (route) => {
    const body = route.request().postDataJSON() as { features: ModelSettingsMock['features'] };
    state.requests.push({ method: 'PUT', path: '/settings/features', body });
    state.features = body.features;
    await respond(route, state);
  });
  await page.route('**/api/v1/settings/providers', async (route) => {
    const body = route.request().postDataJSON() as Omit<ModelProviderRecord, 'id'>;
    state.requests.push({ method: 'POST', path: '/settings/providers', body });
    state.providers.push({ ...body, apiKey: body.apiKey ?? '', id: 'provider_' + ++seed });
    await respond(route, state);
  });
  await page.route(/\/api\/v1\/settings\/providers\/[^/]+$/u, async (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!);
    const method = route.request().method();
    const body = method === 'PATCH' ? route.request().postDataJSON() : null;
    state.requests.push({ method, path: '/settings/providers/' + id, body });
    if (method === 'DELETE') {
      const conflicts = state.deleteConflicts[id];
      if (conflicts) {
        await route.fulfill({
          status: 409,
          json: {
            error: {
              code: 'conflict',
              message: '服务商仍被功能使用',
              details: {
                features: conflicts.map(({ label, inherited = false }) => ({
                  feature: 'x',
                  label,
                  inherited,
                })),
              },
            },
          },
        });
        return;
      }
      state.providers = state.providers.filter((provider) => provider.id !== id);
    } else {
      const { clearApiKey, ...patch } = body as Partial<ModelProviderRecord> & {
        clearApiKey?: boolean;
      };
      state.providers = state.providers.map((provider) =>
        provider.id === id
          ? { ...provider, ...patch, ...(clearApiKey ? { apiKey: '' } : {}) }
          : provider,
      );
    }
    await respond(route, state);
  });
}

type FeatureReadiness = { cloze?: boolean; speech?: boolean | string; documentParser?: boolean };

/**
 * Overrides what the real /settings/models reports as usable, for pages that only need to know
 * whether AI cloze, cloud transcription or document parsing are available. A string speech value
 * marks speech as available with that model. Pass a function to read the values per request.
 */
export async function routeFeatureReadiness(
  page: Page,
  readinessOrRead: FeatureReadiness | (() => FeatureReadiness),
) {
  await page.route('**/api/v1/settings/models', async (route) => {
    const readiness = typeof readinessOrRead === 'function' ? readinessOrRead() : readinessOrRead;
    const response = await route.fetch();
    const body = (await response.json()) as { data: ModelSettingsView };
    const features = body.data.resolvedFeatures;
    if (readiness.cloze !== undefined)
      features.cloze = { ...features.cloze, available: readiness.cloze, reason: null };
    if (readiness.speech !== undefined)
      features.speech = {
        ...features.speech,
        available: readiness.speech !== false,
        model: typeof readiness.speech === 'string' ? readiness.speech : features.speech.model,
        reason: null,
      };
    if (readiness.documentParser !== undefined)
      body.data.documentParser = {
        ...body.data.documentParser,
        configured: readiness.documentParser,
        keyConfigured: readiness.documentParser,
      };
    await route.fulfill({ response, json: body });
  });
}
