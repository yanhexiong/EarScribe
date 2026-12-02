import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { DomainError } from '@listening/domain';
import {
  effectiveModelProtocol,
  effectiveModelStructuredOutput,
  modelProviderEndpoint,
  supportsChatStructuredOutput,
  type ModelProviderRecord,
  type ModelProviderProtocol,
} from '@listening/contracts';
import {
  createOpenAICompatibleSpeechProvider,
  createOpenAICompatibleTtsProvider,
  createTextProvider,
  isSiliconFlowHost,
  ProviderError,
  readLimited,
} from '@listening/providers';
import { modelFeatureReferences, readModelSettings, type Runtime } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { markRequestCommitted, requestSignal } from './request-scope.js';
import {
  apiTestSchema,
  createProviderSchema,
  maximumModelListBytes,
  modelFetchTimeoutMs,
  modelTestSchema,
  modelTestTimeoutMs,
  updateProviderSchema,
} from './model-settings-schemas.js';
import { findProvider } from './model-settings-provider-helpers.js';
import { referencesConflict, saveSettings } from './model-settings-shared.js';
import { catalogModelId, classifyModelCatalog, modelCatalogEntries } from './model-classifier.js';

const siliconFlowSubtypes = [
  'text-to-speech',
  'speech-to-text',
  'embedding',
  'reranker',
  'text-to-image',
] as const;

async function fetchSiliconFlowSubtypes(
  endpoint: string,
  headers: HeadersInit,
  signal: AbortSignal,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(3_500)]);
  const results = await Promise.allSettled(
    siliconFlowSubtypes.map(async (subtype) => {
      const url = new URL(endpoint);
      url.searchParams.set('sub_type', subtype);
      const response = await fetch(url.toString(), { headers, signal: deadline });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return [];
      }
      const bytes = await readLimited(response, maximumModelListBytes);
      return modelCatalogEntries(JSON.parse(new TextDecoder().decode(bytes))).flatMap((item) => {
        const id = catalogModelId(item);
        return id ? [id] : [];
      });
    }),
  );
  const subtypes = new Map<string, string | null>();
  for (const [index, result] of results.entries())
    if (result.status === 'fulfilled')
      for (const id of new Set(result.value))
        subtypes.set(id, subtypes.has(id) ? null : siliconFlowSubtypes[index]!);
  return subtypes;
}

function registerProviderCrudRoutes(route: RouteRegistrar, runtime: Runtime): void {
  route('POST', '/settings/providers', (request) => {
    const input = createProviderSchema.parse(request.body ?? {});
    const settings = readModelSettings(runtime.dir);
    const provider: ModelProviderRecord = {
      id: `provider_${randomUUID()}`,
      name: input.name,
      protocol: input.protocol,
      baseURL: input.baseURL,
      apiKey: input.apiKey ?? '',
      ...(input.structuredOutput ? { structuredOutput: input.structuredOutput } : {}),
      models: input.models,
    };
    const next = { ...settings, providers: [...settings.providers, provider] };
    const view = saveSettings(runtime.dir, next);
    markRequestCommitted(request);
    return view;
  });

  route('PATCH', '/settings/providers/:id', (request) => {
    const input = updateProviderSchema.parse(request.body ?? {});
    const settings = readModelSettings(runtime.dir);
    const providerId = (request.params as Record<string, string>).id;
    const provider = settings.providers.find((item) => item.id === providerId);
    if (!provider) throw new DomainError('not_found', '服务商不存在');
    const next = structuredClone(settings);
    const updated = next.providers.find((item) => item.id === providerId)!;
    const removedModels = input.models
      ? provider.models.filter((model) => !input.models!.some((item) => item.id === model.id))
      : [];
    const references = removedModels.flatMap((model) =>
      modelFeatureReferences(settings, providerId, model.id),
    );
    if (references.length) throw referencesConflict('模型仍被功能使用', references);

    if (input.name !== undefined) updated.name = input.name;
    if (input.protocol !== undefined) updated.protocol = input.protocol;
    if (input.baseURL !== undefined) updated.baseURL = input.baseURL;
    if (input.apiKey !== undefined) updated.apiKey = input.apiKey;
    else if (input.clearApiKey === true) updated.apiKey = '';
    if (input.models !== undefined) updated.models = input.models;
    if (input.structuredOutput !== undefined) updated.structuredOutput = input.structuredOutput;
    else if (!supportsChatStructuredOutput(updated)) delete updated.structuredOutput;

    const view = saveSettings(runtime.dir, next);
    markRequestCommitted(request);
    return view;
  });

  route('DELETE', '/settings/providers/:id', (request) => {
    const providerId = (request.params as Record<string, string>).id;
    const settings = readModelSettings(runtime.dir);
    if (!settings.providers.some((item) => item.id === providerId))
      throw new DomainError('not_found', '服务商不存在');
    const references = modelFeatureReferences(settings, providerId);
    if (references.length) throw referencesConflict('服务商仍被功能使用', references);
    const next = {
      ...settings,
      providers: settings.providers.filter((provider) => provider.id !== providerId),
    };
    const view = saveSettings(runtime.dir, next);
    markRequestCommitted(request);
    return view;
  });
}

export function registerModelProviderRoutes(route: RouteRegistrar, runtime: Runtime): void {
  registerProviderCrudRoutes(route, runtime);

  route(
    'POST',
    '/settings/providers/:id/models/fetch',
    async (request) => {
      const provider = findProvider(runtime.dir, (request.params as Record<string, string>).id);
      const signal = requestSignal(request);
      const endpoint = modelProviderEndpoint(provider.baseURL, provider.protocol, 'models');
      const siliconFlow = isSiliconFlowHost(new URL(endpoint).hostname);
      const headers: HeadersInit =
        provider.protocol === 'anthropic-messages' && !siliconFlow
          ? { 'x-api-key': provider.apiKey, 'anthropic-version': '2026-10-21' }
          : provider.apiKey
            ? { authorization: `Bearer ${provider.apiKey}` }
            : {};
      const catalogHeaders = { ...headers, accept: 'application/json' };
      const subtypeQueries = new AbortController();
      const subtypes = siliconFlow
        ? fetchSiliconFlowSubtypes(
            endpoint,
            catalogHeaders,
            AbortSignal.any([signal, subtypeQueries.signal]),
          )
        : undefined;
      let response: Response;
      try {
        response = await fetch(endpoint, {
          headers: catalogHeaders,
          signal: AbortSignal.any([signal, AbortSignal.timeout(modelFetchTimeoutMs)]),
        });
      } catch (error) {
        subtypeQueries.abort();
        if (signal.aborted) throw signal.reason ?? error;
        return { models: [], message: '暂时无法拉取模型列表，请手动填写模型名称。' };
      }
      if (!response.ok) {
        subtypeQueries.abort();
        try {
          await response.body?.cancel();
        } catch {}
        return { models: [], message: '暂时无法拉取模型列表，请手动填写模型名称。' };
      }
      try {
        const bytes = await readLimited(response, maximumModelListBytes);
        const text = new TextDecoder().decode(bytes);
        let value: unknown = JSON.parse(text);
        if (subtypes) {
          const byId = await subtypes;
          signal.throwIfAborted();
          value = {
            data: modelCatalogEntries(value).map((item) => {
              const subtype = byId.get(catalogModelId(item) ?? '');
              return subtype ? { ...item, sub_type: subtype } : item;
            }),
          };
        }
        const settings = readModelSettings(runtime.dir);
        const secrets = settings.providers
          .map((item) => item.apiKey)
          .concat(provider.apiKey, settings.documentParser.apiKey);
        const models = classifyModelCatalog(value, provider.protocol, secrets);
        return models.length
          ? { models }
          : { models: [], message: '暂时没有可用的模型列表，请手动填写模型名称。' };
      } catch (error) {
        subtypeQueries.abort();
        if (signal.aborted) throw signal.reason ?? error;
        return { models: [], message: '无法读取模型列表，请手动填写模型名称。' };
      }
    },
    { processingTimeoutMs: 20_000 },
  );

  route(
    'POST',
    '/settings/providers/:id/test',
    async (request) => {
      const input = modelTestSchema.parse(request.body ?? {});
      const provider = findProvider(runtime.dir, (request.params as Record<string, string>).id);
      const signal = requestSignal(request);
      const startedAt = performance.now();
      let protocol: ModelProviderProtocol | undefined;
      try {
        const model = provider.models.find((item) => item.id === input.model);
        if (!model)
          return modelTestResult(false, startedAt, '请先将此模型加入服务商配置，再测试连接。');
        protocol = effectiveModelProtocol(provider, model);
        if (protocol === 'openai-speech') {
          if (!model.capabilities.includes('tts'))
            return modelTestResult(false, startedAt, '此模型未声明语音合成能力，请检查模型配置。');
          const tts = createOpenAICompatibleTtsProvider({
            baseUrl: provider.baseURL,
            apiKey: provider.apiKey,
            model: model.id,
            voice: model.voice,
            timeoutMs: modelTestTimeoutMs,
          });
          await tts.synthesize({ input: 'EarScribe connection test.', signal });
          signal.throwIfAborted();
          return modelTestResult(true, startedAt, '连接成功，语音合成测试通过。');
        }
        if (protocol === 'openai-audio') {
          if (!model.capabilities.includes('speech'))
            return modelTestResult(false, startedAt, '此模型未声明语音能力，请检查模型配置。');
          const speech = createOpenAICompatibleSpeechProvider({
            baseUrl: provider.baseURL,
            apiKey: provider.apiKey,
            model: input.model,
            timeoutMs: modelTestTimeoutMs,
          });
          await speech.transcribe({
            audio: oneSecondSilenceWav(),
            filename: 'silence.wav',
            contentType: 'audio/wav',
            language: 'en',
            signal,
          });
          signal.throwIfAborted();
          return modelTestResult(true, startedAt, '连接成功，1 秒静音音频测试通过。');
        }
        if (
          !model.capabilities.some((capability) => capability === 'text' || capability === 'vision')
        )
          return modelTestResult(false, startedAt, '此模型未声明文字或图片能力，请检查模型配置。');
        const text = createTextProvider({
          baseUrl: provider.baseURL,
          apiKey: provider.apiKey,
          model: input.model,
          protocol,
          structuredOutput: effectiveModelStructuredOutput(provider, model),
          timeoutMs: modelTestTimeoutMs,
        });
        const generated = await text.generateStructured({
          purpose: 'provider-connection-test',
          instructions: 'Return the JSON object {"ok":true}.',
          input: 'Test structured JSON generation.',
          schemaName: 'provider_test',
          schema: apiTestSchema,
          signal,
        });
        signal.throwIfAborted();
        const result = z.object({ ok: z.literal(true) }).safeParse(generated.data);
        return result.success
          ? modelTestResult(true, startedAt, '连接成功，结构化输出测试通过。')
          : modelTestResult(false, startedAt, '模型返回内容未通过本地结构校验。');
      } catch (error) {
        if (signal.aborted) throw signal.reason ?? error;
        return modelTestResult(false, startedAt, providerFailureMessage(error, protocol));
      }
    },
    { processingTimeoutMs: 60_000 },
  );
}

function modelTestResult(ok: boolean, startedAt: number, message: string) {
  return { ok, durationMs: Math.max(0, Math.round(performance.now() - startedAt)), message };
}

function providerFailureMessage(
  error: unknown,
  protocol: ModelProviderProtocol | undefined,
): string {
  if (error instanceof ProviderError) {
    if (error.kind === 'timeout' || error.status === 408 || error.status === 504)
      return '模型服务响应超时，已停止本次测试。请检查服务地址，或稍后重试。';
    if (error.kind === 'configuration') return '服务商配置不完整，请检查地址、密钥和模型名称。';
    if (error.kind === 'unsupported_capability' || error.status === 400 || error.status === 415)
      return protocol === 'openai-speech'
        ? '模型拒绝了测试请求，请确认协议和音色配置。'
        : '模型拒绝了测试请求，请确认协议和结构化输出配置。';
    if (error.kind === 'invalid_response') return '模型返回内容格式不正确，请检查协议和模型配置。';
    if (error.status === 401 || error.status === 403)
      return '模型服务认证失败，请检查密钥和模型访问权限。';
    return '无法连接模型服务，请检查地址和网络后重试。';
  }
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return '模型服务响应超时，已停止本次测试。请检查服务地址，或稍后重试。';
  return '模型服务测试失败，请检查设置后重试。';
}

function oneSecondSilenceWav(): Uint8Array {
  const sampleRate = 16_000;
  const channels = 1;
  const bitsPerSample = 16;
  const dataBytes = sampleRate * channels * (bitsPerSample / 8);
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28);
  wav.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  wav.writeUInt16LE(bitsPerSample, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}
