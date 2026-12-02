import { randomUUID } from 'node:crypto';
import {
  modelSupportsCapability,
  protocolCapabilities,
  type ModelFeatureKey,
  type ModelProviderTemplate,
} from '@listening/contracts';
import { DomainError } from '@listening/domain';
import { getModelSettingsView, readModelSettings, type Runtime } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { markRequestCommitted } from './request-scope.js';
import { providerTemplateSchema } from './model-settings-schemas.js';
import { findProvider } from './model-settings-provider-helpers.js';
import { saveSettings } from './model-settings-shared.js';

function profileKey(provider: ModelProviderTemplate['providers'][number]) {
  return JSON.stringify([
    provider.name,
    provider.protocol,
    provider.baseURL,
    provider.structuredOutput ?? null,
    provider.models.map((model) => [
      model.id,
      model.label ?? null,
      model.protocol ?? null,
      model.structuredOutput ?? null,
      model.voice ?? null,
      model.capabilities
        .filter((capability) => modelSupportsCapability(provider, model, capability))
        .sort(),
    ]),
  ]);
}

export function registerModelProfileRoutes(route: RouteRegistrar, runtime: Runtime) {
  route('POST', '/settings/providers/:id/activate', (request) => {
    const provider = findProvider(runtime.dir, (request.params as { id: string }).id);
    const settings = readModelSettings(runtime.dir);
    const choices = [
      ['defaultText', 'text'],
      ['subtitleVision', 'vision'],
      ['speech', 'speech'],
      ['tts', 'tts'],
    ] as const;
    let applied = false;
    for (const [feature, capability] of choices) {
      const now = settings.features[feature];
      const matching = provider.models.filter((model) =>
        modelSupportsCapability(provider, model, capability),
      );
      const model =
        (now && now !== 'off' && now.providerId === provider.id
          ? matching.find((candidate) => candidate.id === now.model)
          : undefined) ?? matching[0];
      if (!model) continue;
      settings.features[feature] = { providerId: provider.id, model: model.id };
      applied = true;
    }
    if (!applied) throw new DomainError('validation_error', '请先添加至少一个可用模型。');
    const view = saveSettings(runtime.dir, settings);
    markRequestCommitted(request);
    return view;
  });

  route('GET', '/settings/provider-template', (): ModelProviderTemplate => {
    const view = getModelSettingsView(runtime.dir);
    return {
      version: 1,
      providers: view.providers.map(({ keyConfigured: _key, ...provider }) => provider),
      features: view.features,
    };
  });

  route('POST', '/settings/provider-template', (request) => {
    const input = providerTemplateSchema.parse(request.body);
    const settings = readModelSettings(runtime.dir);
    const current = new Map(
      settings.providers.map((provider) => [profileKey(provider), provider.id]),
    );
    const imported = new Map<string, { providerId: string; models: Set<string> }>();
    for (const source of input.providers) {
      if (imported.has(source.id))
        throw new DomainError('validation_error', '模板中的服务商编号不能重复。');
      // Old version-1 templates could contain capabilities that the inherited protocol
      // could never serve. Keep their usable capabilities without guessing a new protocol.
      const provider = {
        ...source,
        models: source.models.map((model) =>
          model.protocol === undefined && model.structuredOutput === undefined
            ? {
                ...model,
                capabilities: model.capabilities.filter((capability) =>
                  protocolCapabilities(source.protocol).includes(capability),
                ),
              }
            : model,
        ),
      };
      const key = profileKey(provider);
      const providerId = current.get(key) ?? `provider_${randomUUID()}`;
      if (!current.has(key)) {
        settings.providers.push({ ...provider, id: providerId, apiKey: '' });
        current.set(key, providerId);
      }
      imported.set(provider.id, {
        providerId,
        models: new Set(provider.models.map((model) => model.id)),
      });
    }
    for (const feature of Object.keys(input.features) as ModelFeatureKey[]) {
      const assignment = input.features[feature];
      if (!assignment || assignment === 'off') {
        settings.features[feature] = assignment;
        continue;
      }
      const target = imported.get(assignment.providerId);
      if (!target?.models.has(assignment.model))
        throw new DomainError('validation_error', '模板中的功能分配引用了不存在的服务商或模型。');
      settings.features[feature] = { providerId: target.providerId, model: assignment.model };
    }
    const view = saveSettings(runtime.dir, settings);
    markRequestCommitted(request);
    return view;
  });
}
