import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchedModelRecord } from '@listening/contracts';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import {
  siliconFlowCatalog,
  siliconFlowModelIds,
} from '../../../tests/fixtures/mixed-provider-catalog.js';
import {
  defaultModelSettings,
  readModelSettings,
  saveModelSettings,
  type ModelSettingsConfig,
  type Runtime,
} from '@listening/runtime';

const textKey = 'model-routes-secret-5e48';
const speechKey = 'speech-routes-secret-7651';
const parserKey = 'parser-routes-secret-1836';
const legacyKey = 'legacy-routes-secret-2674';
const createdKey = 'created-routes-secret-1429';
const anthropicKey = 'anthropic-routes-secret-3421';
const audioKey = 'audio-discovery-secret-7352';
const allTestKeys = [textKey, speechKey, parserKey, legacyKey, createdKey, anthropicKey, audioKey];
const unknownCatalogModel: FetchedModelRecord = {
  id: 'fixture-listed-model',
  category: 'unknown',
  supported: true,
  capabilities: [],
  inferred: true,
  reason: 'needs_review',
};

let dir: string;
let built: Awaited<ReturnType<typeof buildServerForTest>>;
let providerServer: ReturnType<typeof createServer>;
let baseURL: string;
let catalogResponse: unknown;
let providerRequests: Array<{
  method: string;
  url: string;
  authorization?: string;
  anthropicVersion?: string;
  body: Buffer;
}>;
let failureMode: 'none' | 'models' | 'auth' | 'hang' = 'none';
let providerRequestStarted: Promise<void>;
let markProviderRequestStarted: () => void;
let providerResponseClosed: Promise<void>;
let markProviderResponseClosed: () => void;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-model-settings-routes-'));
  providerRequests = [];
  catalogResponse = { data: [{ id: 'fixture-listed-model', owned_by: 'local' }] };
  failureMode = 'none';
  providerRequestStarted = new Promise<void>((resolve) => {
    markProviderRequestStarted = resolve;
  });
  providerResponseClosed = new Promise<void>((resolve) => {
    markProviderResponseClosed = resolve;
  });
  providerServer = createServer((request, response) => {
    void handleProviderRequest(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    providerServer.once('error', reject);
    providerServer.listen(0, '127.0.0.1', resolve);
  });
  const address = providerServer.address() as AddressInfo;
  baseURL = `http://127.0.0.1:${address.port}/v1`;
  built = await buildServerForTest({ dataDir: dir, serveWeb: false });
  const settings = fixtureSettings(baseURL);
  saveModelSettings(dir, settings);
});

afterEach(async () => {
  await built?.server.close();
  if (providerServer?.listening) {
    await new Promise<void>((resolve) => {
      providerServer.closeAllConnections();
      providerServer.close(() => resolve());
    });
  }
  await rm(dir, { recursive: true, force: true });
});

function fixtureSettings(url: string): ModelSettingsConfig {
  const settings = defaultModelSettings();
  settings.providers = [
    {
      id: 'provider-text',
      name: 'Local text fixture',
      protocol: 'openai-chat',
      baseURL: url,
      apiKey: textKey,
      structuredOutput: 'json_object',
      models: [{ id: 'fixture-text', capabilities: ['text', 'vision'] }],
    },
    {
      id: 'provider-speech',
      name: 'Local speech fixture',
      protocol: 'openai-audio',
      baseURL: url,
      apiKey: speechKey,
      models: [{ id: 'fixture-speech', capabilities: ['speech'] }],
    },
  ];
  settings.features = {
    defaultText: { providerId: 'provider-text', model: 'fixture-text' },
    translation: null,
    cloze: null,
    summary: null,
    subtitleVision: null,
    speech: { providerId: 'provider-speech', model: 'fixture-speech' },
    tts: null,
  };
  settings.documentParser = {
    baseURL: 'https://mineru.example/api/v4',
    model: 'fixture-parser',
    apiKey: '',
  };
  return settings;
}

async function handleProviderRequest(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = Buffer.concat(chunks);
  providerRequests.push({
    method: request.method ?? '',
    url: request.url ?? '',
    authorization:
      typeof request.headers.authorization === 'string'
        ? request.headers.authorization
        : typeof request.headers['x-api-key'] === 'string'
          ? request.headers['x-api-key']
          : undefined,
    anthropicVersion:
      typeof request.headers['anthropic-version'] === 'string'
        ? request.headers['anthropic-version']
        : undefined,
    body,
  });

  if (failureMode === 'hang' && request.method === 'POST') {
    markProviderRequestStarted();
    response.once('close', markProviderResponseClosed);
    await new Promise<void>((resolve) => response.once('close', () => resolve()));
    return;
  }
  if (failureMode === 'models' && request.url?.endsWith('/models')) {
    response.writeHead(503, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'manual model entry required' }));
    return;
  }
  if (failureMode === 'auth' && request.method === 'POST') {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: `invalid ${request.headers.authorization ?? ''}` }));
    return;
  }
  if (request.method === 'GET' && request.url?.endsWith('/models')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(catalogResponse));
    return;
  }
  if (request.url?.endsWith('/audio/transcriptions')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ text: '', words: [], segments: [] }));
    return;
  }
  if (request.url?.endsWith('/audio/speech')) {
    response.writeHead(200, { 'content-type': 'audio/wav' });
    response.end(Buffer.from('RIFF0000WAVEfixture'));
    return;
  }
  if (request.url?.endsWith('/chat/completions')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        id: 'fixture-response',
        model: 'fixture-text',
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
      }),
    );
    return;
  }
  if (request.url?.endsWith('/responses')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'completed', output_text: '{"ok":true}' }));
    return;
  }
  if (request.url?.endsWith('/messages')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', name: 'listening_structured_output', input: { ok: true } }],
      }),
    );
    return;
  }
  response.writeHead(404, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: 'unhandled fake endpoint' }));
}

function expectNoSecrets(response: { body: string }, secrets: readonly string[]) {
  for (const secret of [...allTestKeys, ...secrets])
    if (secret.length > 0) expect(response.body).not.toContain(secret);
}

describe('model settings routes', () => {
  it('enriches SiliconFlow catalog entries by subtype even when other filtered queries fail', async () => {
    const settings = readModelSettings(built.runtime.dir);
    settings.providers[0]!.baseURL = 'https://api.siliconflow.cn/v1';
    saveModelSettings(built.runtime.dir, settings);
    const ttsId = 'gateway/brand-new-052';
    const asrId = 'gateway/opaque-983';
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const request = new URL(String(url));
      expect(request.origin + request.pathname).toBe('https://api.siliconflow.cn/v1/models');
      switch (request.searchParams.get('sub_type')) {
        case null:
          return Response.json({ data: [{ id: ttsId }, { id: asrId }, { id: 'Qwen/Qwen3-8B' }] });
        case 'text-to-speech':
          return Response.json({ data: [{ id: ttsId }, { id: 'not-in-main' }] });
        case 'speech-to-text':
          return Response.json({ data: [{ id: asrId }] });
        case 'embedding':
          throw new Error('mock network failure');
        default:
          return new Response(null, { status: 503 });
      }
    });
    try {
      const response = await built.server.inject({
        method: 'POST',
        url: '/api/v1/settings/providers/provider-text/models/fetch',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data.models).toMatchObject([
        {
          id: ttsId,
          category: 'tts',
          supported: true,
          protocol: 'openai-speech',
          capabilities: ['tts'],
          reason: 'catalog_metadata',
        },
        { id: asrId, category: 'asr', supported: true, protocol: 'openai-audio' },
        { id: 'Qwen/Qwen3-8B', category: 'text' },
      ]);
      expect(response.json().data.models).toHaveLength(3);
      expect(fetch).toHaveBeenCalledTimes(6);
    } finally {
      fetch.mockRestore();
    }
  });

  it('uses the same provider account for catalog discovery, five model transports, and key-free templates', async () => {
    catalogResponse = siliconFlowCatalog;
    const [text, vision, speech, tts] = siliconFlowModelIds;
    const name = 'Mixed SiliconFlow fixture';
    const models = [
      { id: text, protocol: 'openai-chat', capabilities: ['text'], structuredOutput: 'prompt' },
      { id: vision, protocol: 'openai-chat', capabilities: ['text', 'vision'] },
      { id: speech, protocol: 'openai-audio', capabilities: ['speech'] },
      { id: 'responses-model', capabilities: ['text'] },
      { id: 'messages-model', protocol: 'anthropic-messages', capabilities: ['text'] },
      { id: tts, protocol: 'openai-speech', capabilities: ['tts'], voice: 'alex' },
    ];
    const created = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers',
      payload: {
        name,
        protocol: 'openai-responses',
        baseURL: baseURL + '/chat/completions',
        apiKey: createdKey,
        structuredOutput: 'json_object',
        models,
      },
    });
    expect(created.statusCode).toBe(200);
    const { id } = created.json().data.providers.at(-1);
    const url = `/api/v1/settings/providers/${id}`;
    expect(created.json().data.providers.at(-1)).toMatchObject({ keyConfigured: true, models });
    expectNoSecrets(created, []);

    const catalog = await built.server.inject({ method: 'POST', url: url + '/models/fetch' });
    expect(catalog.statusCode).toBe(200);
    const fetched = catalog.json<{ data: { models: FetchedModelRecord[] } }>().data.models;
    expect(
      fetched.map(({ category, supported, capabilities, protocol }) => [
        category,
        supported,
        capabilities,
        protocol,
      ]),
    ).toEqual([
      ['text', true, ['text'], 'openai-responses'],
      ['multimodal', true, ['text', 'vision'], 'openai-responses'],
      ['asr', true, ['speech'], 'openai-audio'],
      ['tts', true, ['tts'], 'openai-speech'],
      ['embedding', false, [], undefined],
      ['rerank', false, [], undefined],
      ['image_gen', false, [], undefined],
      ['video_gen', false, [], undefined],
    ]);
    expect(providerRequests.at(-1)).toMatchObject({
      method: 'GET',
      url: '/v1/models',
      authorization: `Bearer ${createdKey}`,
    });
    expectNoSecrets(catalog, []);

    const applied = await built.server.inject({ method: 'POST', url: url + '/activate' });
    expect(applied.statusCode).toBe(200);
    expect(applied.json().data.resolvedFeatures).toMatchObject({
      defaultText: { providerId: id, model: text, protocol: 'openai-chat', available: true },
      subtitleVision: { providerId: id, model: vision, protocol: 'openai-chat', available: true },
      speech: { providerId: id, model: speech, protocol: 'openai-audio', available: true },
      tts: {
        providerId: id,
        model: tts,
        protocol: 'openai-speech',
        available: true,
        inherited: false,
      },
    });
    expect(providerRequests).toHaveLength(1);

    for (const model of models) {
      const result = await built.server.inject({
        method: 'POST',
        url: url + '/test',
        payload: { model: model.id },
      });
      expect(result.statusCode).toBe(200);
      expect(result.json().data).toMatchObject({ ok: true });
      expectNoSecrets(result, []);
    }
    const [
      ,
      textRequest,
      visionRequest,
      speechRequest,
      responsesRequest,
      messagesRequest,
      ttsRequest,
    ] = providerRequests;
    expect(providerRequests.slice(1).map((request) => request.url)).toEqual([
      '/v1/chat/completions',
      '/v1/chat/completions',
      '/v1/audio/transcriptions',
      '/v1/responses',
      '/v1/messages',
      '/v1/audio/speech',
    ]);
    expect(
      providerRequests
        .slice(1, 5)
        .every((request) => request.authorization === `Bearer ${createdKey}`),
    ).toBe(true);
    expect(JSON.parse(ttsRequest!.body.toString())).toEqual({
      model: tts,
      input: 'EarScribe connection test.',
      voice: 'alex',
      response_format: 'wav',
    });
    expect(ttsRequest!.authorization).toBe(`Bearer ${createdKey}`);
    const textBody = JSON.parse(textRequest!.body.toString());
    expect(textBody.model).toBe(text);
    expect(textBody).not.toHaveProperty('response_format');
    expect(JSON.parse(visionRequest!.body.toString())).toMatchObject({
      model: vision,
      response_format: { type: 'json_object' },
    });
    const audioBody = speechRequest!.body;
    expect(audioBody.toString()).toContain(speech);
    expect(audioBody.toString()).toContain('silence.wav');
    const wav = audioBody.indexOf('RIFF');
    expect(wav).toBeGreaterThan(0);
    expect(audioBody.readUInt32LE(wav + 24)).toBe(16_000);
    expect(audioBody.readUInt32LE(wav + 40)).toBe(32_000);
    expect(JSON.parse(responsesRequest!.body.toString())).toMatchObject({
      model: 'responses-model',
      text: { format: { type: 'json_schema' } },
    });
    expect(messagesRequest).toMatchObject({
      authorization: createdKey,
      anthropicVersion: expect.any(String),
    });
    expect(JSON.parse(messagesRequest!.body.toString())).toMatchObject({ model: 'messages-model' });

    const exported = await built.server.inject('/api/v1/settings/provider-template');
    expect(exported.statusCode).toBe(200);
    expectNoSecrets(exported, []);
    expect(exported.body).not.toMatch(/apiKey|keyConfigured/);
    const template = exported.json().data;
    expect(template.version).toBe(1);
    expect(template.providers.at(-1)).toMatchObject({ models, structuredOutput: 'json_object' });
    expect(template.providers[0].models[0]).not.toHaveProperty('protocol');
    template.providers.at(-1).name = 'Copied mixed fixture';
    const imported = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/provider-template',
      payload: template,
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().data.providers.at(-2)).toMatchObject({
      id,
      keyConfigured: true,
      models,
    });
    const copy = imported.json().data.providers.at(-1);
    expect(copy).toMatchObject({
      name: 'Copied mixed fixture',
      keyConfigured: false,
      models,
      structuredOutput: 'json_object',
    });
    expect(imported.json().data.features.speech).toEqual({ providerId: copy.id, model: speech });
    expect(imported.json().data.features.tts).toEqual({ providerId: copy.id, model: tts });
    expect(imported.json().data.providers[0]).toMatchObject({
      id: 'provider-text',
      keyConfigured: true,
    });
    expectNoSecrets(imported, []);
  });

  it('quick-applies matching models without replacing another provider’s assigned translation', async () => {
    const settings = fixtureSettings(baseURL);
    const selected = { providerId: 'provider-text', model: 'fixture-text' };
    settings.features.translation = selected;
    settings.features.summary = 'off';
    settings.providers.push({
      ...settings.providers[0]!,
      id: 'provider-new',
      name: 'New provider',
      models: [
        { id: 'new-text', capabilities: ['text'] },
        { id: 'new-vision', capabilities: ['vision'] },
      ],
    });
    saveModelSettings(dir, settings);
    const response = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-new/activate',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.features).toMatchObject({
      defaultText: { providerId: 'provider-new', model: 'new-text' },
      subtitleVision: { providerId: 'provider-new', model: 'new-vision' },
      translation: selected,
      summary: 'off',
      speech: { providerId: 'provider-speech', model: 'fixture-speech' },
    });
    expect(providerRequests).toEqual([]);
  });

  it('merges key-free templates, retains existing keys and rejects inline credentials', async () => {
    const template = await built.server.inject('/api/v1/settings/provider-template');
    expect(template.statusCode).toBe(200);
    expectNoSecrets(template, []);
    expect(template.body).not.toMatch(/apiKey|keyConfigured/);
    const payload = template.json().data;
    delete payload.features.tts;
    payload.providers.push({ ...payload.providers[0], id: 'new-id', name: 'Copied profile' });
    const applied = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/provider-template',
      payload,
    });
    expect(applied.statusCode).toBe(200);
    expect(applied.json().data.features.tts).toBeNull();
    expect(applied.json().data.providers).toMatchObject([
      { id: 'provider-text', keyConfigured: true },
      { id: 'provider-speech', keyConfigured: true },
      { name: 'Copied profile', keyConfigured: false },
    ]);
    payload.providers[0].apiKey = createdKey;
    const refused = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/provider-template',
      payload,
    });
    expect(refused.statusCode).toBe(400);
    expectNoSecrets(refused, []);
  });

  it('tests a keyless loopback Chat Completions provider without an authorization header', async () => {
    const settings = fixtureSettings(baseURL);
    settings.providers[0]!.apiKey = '';
    saveModelSettings(dir, settings);
    const view = await built.server.inject('/api/v1/settings/models');
    expect(view.json().data.resolvedFeatures.defaultText.available).toBe(true);
    const response = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/test',
      payload: { model: 'fixture-text' },
    });
    expect(response.json().data.ok).toBe(true);
    expect(providerRequests.at(-1)?.authorization).toBeUndefined();
  });

  it('serves key-free settings and tests structured text plus one second of speech audio', async () => {
    const settings = await built.server.inject('/api/v1/settings/models');
    expect(settings.statusCode).toBe(200);
    expect(settings.json().data).toMatchObject({
      version: 2,
      providers: [
        expect.objectContaining({ id: 'provider-text', keyConfigured: true }),
        expect.objectContaining({ id: 'provider-speech', keyConfigured: true }),
      ],
      resolvedFeatures: {
        translation: expect.objectContaining({ inherited: true, available: true }),
      },
    });
    expectNoSecrets(settings, [textKey, speechKey, parserKey]);

    const textTest = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/test',
      payload: { model: 'fixture-text' },
    });
    expect(textTest.statusCode).toBe(200);
    expect(textTest.json().data).toMatchObject({
      ok: true,
      durationMs: expect.any(Number),
      message: '连接成功，结构化输出测试通过。',
    });
    const textBody = JSON.parse(
      providerRequests.find((item) => item.url.endsWith('/chat/completions'))!.body.toString(),
    ) as { response_format?: { type?: string }; model?: string };
    expect(textBody.model).toBe('fixture-text');
    expect(textBody.response_format?.type).toBe('json_object');
    expect(providerRequests.at(-1)?.authorization).toBe(`Bearer ${textKey}`);
    expectNoSecrets(textTest, [textKey, speechKey, parserKey]);

    const speechTest = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-speech/test',
      payload: { model: 'fixture-speech' },
    });
    expect(speechTest.statusCode).toBe(200);
    expect(speechTest.json().data).toMatchObject({
      ok: true,
      durationMs: expect.any(Number),
      message: '连接成功，1 秒静音音频测试通过。',
    });
    const audioRequest = providerRequests.find((item) =>
      item.url.endsWith('/audio/transcriptions'),
    )!;
    expect(audioRequest.authorization).toBe(`Bearer ${speechKey}`);
    expect(audioRequest.body.toString()).toContain('silence.wav');
    expect(audioRequest.body.toString()).toContain('fixture-speech');
    expectNoSecrets(speechTest, [textKey, speechKey, parserKey]);
  });

  it('allows a configured vision-only model to test its text protocol connection', async () => {
    const updated = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: {
        models: [
          { id: 'fixture-text', capabilities: ['text', 'vision'] },
          { id: 'fixture-vision', capabilities: ['vision'] },
        ],
      },
    });
    expect(updated.statusCode).toBe(200);
    const response = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/test',
      payload: { model: 'fixture-vision' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.ok).toBe(true);
    expect(JSON.parse(providerRequests.at(-1)!.body.toString()).model).toBe('fixture-vision');
    expectNoSecrets(response, [textKey, speechKey, parserKey]);
  });

  it('fetches model IDs but falls back to manual entry without surfacing upstream errors', async () => {
    const fetched = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/models/fetch',
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().data.models).toEqual([unknownCatalogModel]);
    expect(providerRequests.at(-1)?.authorization).toBe(`Bearer ${textKey}`);
    expectNoSecrets(fetched, [textKey, speechKey, parserKey]);

    failureMode = 'models';
    const unavailable = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/models/fetch',
    });
    expect(unavailable.statusCode).toBe(200);
    expect(unavailable.json().data).toEqual({
      models: [],
      message: '暂时无法拉取模型列表，请手动填写模型名称。',
    });
    expectNoSecrets(unavailable, [textKey, speechKey, parserKey]);

    failureMode = 'none';
    const anthropic = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers',
      payload: {
        name: 'Local Messages fixture',
        protocol: 'anthropic-messages',
        baseURL,
        apiKey: anthropicKey,
        models: [],
      },
    });
    expect(anthropic.statusCode).toBe(200);
    const anthropicId = anthropic
      .json()
      .data.providers.find(
        (provider: { name: string }) => provider.name === 'Local Messages fixture',
      ).id;
    const anthropicModels = await built.server.inject({
      method: 'POST',
      url: `/api/v1/settings/providers/${anthropicId}/models/fetch`,
    });
    expect(anthropicModels.statusCode).toBe(200);
    expect(anthropicModels.json().data.models).toEqual([unknownCatalogModel]);
    expect(providerRequests.at(-1)?.url).toBe('/v1/models');
    expect(providerRequests.at(-1)?.authorization).toBe(anthropicKey);
    expect(providerRequests.at(-1)?.anthropicVersion).toBe('2026-10-21');
    expectNoSecrets(anthropic, [anthropicKey]);
    expectNoSecrets(anthropicModels, [anthropicKey]);

    const audioProvider = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers',
      payload: {
        name: 'Local Audio fixture',
        protocol: 'openai-audio',
        baseURL,
        apiKey: audioKey,
        models: [],
      },
    });
    const audioProviderId = audioProvider
      .json()
      .data.providers.find(
        (provider: { name: string }) => provider.name === 'Local Audio fixture',
      ).id;
    const audioModels = await built.server.inject({
      method: 'POST',
      url: `/api/v1/settings/providers/${audioProviderId}/models/fetch`,
    });
    expect(audioModels.json().data.models).toEqual([unknownCatalogModel]);
    const refreshed = await built.server.inject('/api/v1/settings/models');
    expectNoSecrets(refreshed, []);
    expect(
      refreshed
        .json()
        .data.providers.find((provider: { id: string }) => provider.id === audioProviderId).models,
    ).toEqual([]);
    expectNoSecrets(audioProvider, [audioKey]);
    expectNoSecrets(audioModels, [audioKey]);
  });

  it('returns precise 409 conflicts when a referenced model or provider is removed', async () => {
    const removeModel = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { models: [] },
    });
    expect(removeModel.statusCode).toBe(409);
    expect(removeModel.json().error).toMatchObject({ code: 'conflict' });
    expect(removeModel.json().error.message).toBe('模型仍被功能使用');
    expect(removeModel.json().error.details.features).toEqual([
      { feature: 'defaultText', label: '默认文字模型', inherited: false },
      { feature: 'translation', label: '句子翻译', inherited: true },
      { feature: 'cloze', label: 'AI 挖空', inherited: true },
      { feature: 'summary', label: '学习总结', inherited: true },
      { feature: 'subtitleVision', label: '画面字幕识别', inherited: true },
    ]);
    expectNoSecrets(removeModel, [textKey, speechKey, parserKey]);

    const removeProvider = await built.server.inject({
      method: 'DELETE',
      url: '/api/v1/settings/providers/provider-text',
    });
    expect(removeProvider.statusCode).toBe(409);
    expect(removeProvider.json().error.message).toBe('服务商仍被功能使用');
    expect(removeProvider.json().error.details.features).toEqual([
      { feature: 'defaultText', label: '默认文字模型', inherited: false },
      { feature: 'translation', label: '句子翻译', inherited: true },
      { feature: 'cloze', label: 'AI 挖空', inherited: true },
      { feature: 'summary', label: '学习总结', inherited: true },
      { feature: 'subtitleVision', label: '画面字幕识别', inherited: true },
    ]);
    expectNoSecrets(removeProvider, [textKey, speechKey, parserKey]);

    const invalidProtocolPatch = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { protocol: 'openai-responses', structuredOutput: 'json_schema' },
    });
    expect(invalidProtocolPatch.statusCode).toBe(400);
    expect(invalidProtocolPatch.json().error.message).toContain('仅适用于 Chat Completions');
    expectNoSecrets(invalidProtocolPatch, [textKey, speechKey, parserKey]);
  });

  it('saves mismatched capabilities and reports the unavailable feature on read', async () => {
    const mismatch = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: {
        features: {
          defaultText: { providerId: 'provider-text', model: 'fixture-text' },
          translation: { providerId: 'provider-text', model: 'fixture-text' },
          cloze: null,
          summary: null,
          subtitleVision: { providerId: 'provider-text', model: 'fixture-text' },
          speech: { providerId: 'provider-speech', model: 'fixture-speech' },
        },
      },
    });
    expect(mismatch.statusCode).toBe(200);
    const initialStatus = mismatch.json().data.resolvedFeatures.subtitleVision;
    expect(initialStatus).toMatchObject({
      available: true,
      inherited: false,
      model: 'fixture-text',
    });
    expectNoSecrets(mismatch, [textKey, speechKey, parserKey]);

    const editProvider = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { models: [{ id: 'fixture-text', capabilities: ['text'] }] },
    });
    expect(editProvider.statusCode).toBe(200);
    expect(editProvider.json().data.resolvedFeatures.subtitleVision).toMatchObject({
      available: false,
      reason: '画面字幕识别所选模型未声明图片能力',
    });

    const mismatchAgain = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: { features: mismatch.json().data.features },
    });
    expect(mismatchAgain.statusCode).toBe(200);
    expect(mismatchAgain.json().data.resolvedFeatures.subtitleVision.reason).toBe(
      '画面字幕识别所选模型未声明图片能力',
    );
    expectNoSecrets(editProvider, [textKey, speechKey, parserKey]);
    expectNoSecrets(mismatchAgain, [textKey, speechKey, parserKey]);
  });

  it('rejects newly incompatible models and per-model output modes at the API boundary', async () => {
    const inheritedAudioCaps = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers',
      payload: {
        name: 'Wrong speech protocol',
        protocol: 'openai-chat',
        baseURL,
        apiKey: createdKey,
        models: [{ id: 'speech-over-chat', capabilities: ['speech'] }],
      },
    });
    expect(inheritedAudioCaps.statusCode).toBe(400);
    expect(inheritedAudioCaps.json().error.message).toContain('模型能力与所选传输协议不兼容');
    const implicitPatch = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { models: [{ id: 'fixture-text', capabilities: ['speech'] }] },
    });
    expect(implicitPatch.statusCode).toBe(400);
    expect(implicitPatch.json().error.message).toContain('模型能力与所选传输协议不兼容');

    const explicitPatch = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: {
        models: [
          { id: 'fixture-text', capabilities: ['text'] },
          {
            id: 'audio',
            protocol: 'openai-audio',
            capabilities: ['speech'],
            structuredOutput: 'prompt',
          },
        ],
      },
    });
    expect(explicitPatch.statusCode).toBe(400);
    expect(explicitPatch.json().error.message).toContain('仅适用于 Chat Completions');
    for (const response of [inheritedAudioCaps, implicitPatch, explicitPatch])
      expectNoSecrets(response, []);
    expect(providerRequests).toEqual([]);
  });

  it('keeps inherited mismatches from old settings readable and allows unrelated updates', async () => {
    const legacy = fixtureSettings(baseURL);
    legacy.providers[0]!.models.push({ id: 'speech-over-chat', capabilities: ['speech'] });
    legacy.providers[1]!.models.push({ id: 'text-over-audio', capabilities: ['text'] });
    await writeFile(join(dir, 'secrets.json'), JSON.stringify(legacy));
    const updated = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: {
        features: {
          ...legacy.features,
          cloze: { providerId: 'provider-speech', model: 'text-over-audio' },
          speech: { providerId: 'provider-text', model: 'speech-over-chat' },
        },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.resolvedFeatures).toMatchObject({
      cloze: { available: false, reason: 'AI 挖空不能使用语音转写协议' },
      speech: { available: false, reason: '云端语音转写只支持 OpenAI Audio 协议' },
    });
    expect(updated.json().data.providers[0].models.at(-1)).toEqual({
      id: 'speech-over-chat',
      capabilities: ['speech'],
    });
    expectNoSecrets(updated, []);
  });

  it('returns structural conflicts only for the features that reference missing providers or models', async () => {
    const providerResponse = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: {
        features: {
          defaultText: { providerId: 'missing-provider', model: 'missing-model' },
          translation: null,
          cloze: 'off',
          summary: null,
          subtitleVision: 'off',
          speech: null,
        },
      },
    });
    expect(providerResponse.statusCode).toBe(409);
    expect(providerResponse.json().error.message).toBe('服务商仍被功能使用');
    expect(providerResponse.json().error.details.features).toEqual([
      { feature: 'defaultText', label: '默认文字模型', inherited: false },
      { feature: 'translation', label: '句子翻译', inherited: true },
      { feature: 'summary', label: '学习总结', inherited: true },
    ]);

    const modelResponse = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: {
        features: {
          defaultText: { providerId: 'provider-text', model: 'missing-model' },
          translation: null,
          cloze: 'off',
          summary: null,
          subtitleVision: 'off',
          speech: null,
        },
      },
    });
    expect(modelResponse.statusCode).toBe(409);
    expect(modelResponse.json().error.message).toBe('模型仍被功能使用');
    expect(modelResponse.json().error.details.features).toEqual([
      { feature: 'defaultText', label: '默认文字模型', inherited: false },
      { feature: 'translation', label: '句子翻译', inherited: true },
      { feature: 'summary', label: '学习总结', inherited: true },
    ]);
    expectNoSecrets(providerResponse, [textKey, speechKey, parserKey]);
    expectNoSecrets(modelResponse, [textKey, speechKey, parserKey]);
  });

  it('does not list disabled features as blockers when referenced models are removed', async () => {
    const disabled = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: {
        features: {
          defaultText: { providerId: 'provider-text', model: 'fixture-text' },
          translation: 'off',
          cloze: 'off',
          summary: 'off',
          subtitleVision: 'off',
          speech: { providerId: 'provider-speech', model: 'fixture-speech' },
        },
      },
    });
    expect(disabled.statusCode).toBe(200);

    const removeModel = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { models: [] },
    });
    expect(removeModel.statusCode).toBe(409);
    expect(removeModel.json().error.details.features).toEqual([
      { feature: 'defaultText', label: '默认文字模型', inherited: false },
    ]);

    const removeProvider = await built.server.inject({
      method: 'DELETE',
      url: '/api/v1/settings/providers/provider-text',
    });
    expect(removeProvider.statusCode).toBe(409);
    expect(removeProvider.json().error.details.features).toEqual([
      { feature: 'defaultText', label: '默认文字模型', inherited: false },
    ]);
  });

  it('accepts off for inheritable features and normalizes root off values to unset', async () => {
    const response = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: {
        features: {
          defaultText: 'off',
          translation: 'off',
          cloze: 'off',
          summary: 'off',
          subtitleVision: 'off',
          speech: 'off',
          tts: 'off',
        },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.features).toEqual({
      defaultText: null,
      translation: 'off',
      cloze: 'off',
      summary: 'off',
      subtitleVision: 'off',
      speech: null,
      tts: null,
    });
    const { resolvedFeatures } = response.json().data;
    for (const feature of ['translation', 'cloze', 'summary', 'subtitleVision']) {
      expect(resolvedFeatures[feature]).toMatchObject({
        assigned: 'off',
        inherited: false,
        off: true,
        available: false,
        providerId: null,
        model: null,
        reason: expect.stringMatching(/未启用$/u),
      });
    }
    expect(resolvedFeatures.defaultText).toMatchObject({ off: false, available: false });
    expect(resolvedFeatures.speech).toMatchObject({ off: false, available: false });
    expect(resolvedFeatures.tts).toMatchObject({ off: false, inherited: false, available: false });
    expectNoSecrets(response, [textKey, speechKey, parserKey]);
  });

  it('retains or explicitly clears provider and parser keys', async () => {
    const validFeatures = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/features',
      payload: {
        features: {
          defaultText: { providerId: 'provider-text', model: 'fixture-text' },
          translation: { providerId: 'provider-text', model: 'fixture-text' },
          cloze: null,
          summary: null,
          subtitleVision: null,
          speech: { providerId: 'provider-speech', model: 'fixture-speech' },
        },
      },
    });
    expect(validFeatures.statusCode).toBe(200);
    expect(validFeatures.json().data.features.translation).toEqual({
      providerId: 'provider-text',
      model: 'fixture-text',
    });
    expectNoSecrets(validFeatures, [textKey, speechKey, parserKey]);

    const retained = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { name: 'Renamed fixture' },
    });
    expect(retained.statusCode).toBe(200);
    expect(retained.json().data.providers[0].keyConfigured).toBe(true);
    expectNoSecrets(retained, [textKey, speechKey, parserKey]);

    const blankProviderKey = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { apiKey: ' \r\n\t ' },
    });
    expect(blankProviderKey.statusCode).toBe(200);
    expect(blankProviderKey.json().data.providers[0].keyConfigured).toBe(true);
    expect(readModelSettings(dir).providers[0]?.apiKey).toBe(textKey);

    const replacedProviderKey = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { apiKey: ` \r\n${createdKey} \r\n ` },
    });
    expect(replacedProviderKey.statusCode).toBe(200);
    expectNoSecrets(replacedProviderKey, allTestKeys);

    failureMode = 'auth';
    const failedTest = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/test',
      payload: { model: 'fixture-text' },
    });
    expect(failedTest.json().data.ok).toBe(false);
    expectNoSecrets(failedTest, allTestKeys);
    expect(providerRequests.at(-1)?.authorization).toBe(`Bearer ${createdKey}`);
    failureMode = 'none';

    const fetched = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/models/fetch',
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().data.models).toHaveLength(1);
    expect(providerRequests.at(-1)?.authorization).toBe(`Bearer ${createdKey}`);
    expect(readModelSettings(dir).providers[0]?.apiKey).toBe(createdKey);

    const rejected = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { apiKey: 'embedded\r\nnewline' },
    });
    expect(rejected.statusCode).toBe(400);
    expect(readModelSettings(dir).providers[0]?.apiKey).toBe(createdKey);

    const clearedProviderKey = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings/providers/provider-text',
      payload: { apiKey: '', clearApiKey: true },
    });
    expect(clearedProviderKey.statusCode).toBe(200);
    expect(clearedProviderKey.json().data.providers[0].keyConfigured).toBe(false);
    expectNoSecrets(clearedProviderKey, [textKey, speechKey, parserKey]);

    const setParserKey = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/document-parser',
      payload: {
        baseURL: 'https://mineru.example/api/v4',
        model: 'new-parser',
        apiKey: ` \r\n${parserKey}\r\n `,
      },
    });
    expect(setParserKey.statusCode).toBe(200);
    expect(setParserKey.json().data.documentParser.keyConfigured).toBe(true);
    expectNoSecrets(setParserKey, [textKey, speechKey, parserKey]);

    const retainedParserKey = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/document-parser',
      payload: { baseURL: 'https://mineru.example/api/v4', model: 'new-parser' },
    });
    expect(retainedParserKey.statusCode).toBe(200);
    expect(retainedParserKey.json().data.documentParser.keyConfigured).toBe(true);
    expectNoSecrets(retainedParserKey, [textKey, speechKey, parserKey]);

    const blankParserKey = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/document-parser',
      payload: { baseURL: 'https://mineru.example/api/v4', model: 'new-parser', apiKey: ' \r\n' },
    });
    expect(blankParserKey.statusCode).toBe(200);
    expect(blankParserKey.json().data.documentParser.keyConfigured).toBe(true);
    expect(readModelSettings(dir).documentParser.apiKey).toBe(parserKey);

    const clearedParserKey = await built.server.inject({
      method: 'PUT',
      url: '/api/v1/settings/document-parser',
      payload: { baseURL: 'https://mineru.example/api/v4', model: 'new-parser', clearApiKey: true },
    });
    expect(clearedParserKey.statusCode).toBe(200);
    expect(clearedParserKey.json().data.documentParser.keyConfigured).toBe(false);
    expectNoSecrets(clearedParserKey, [textKey, speechKey, parserKey]);
  });

  it('keeps provider credentials write-only across model settings endpoints', async () => {
    const created = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers',
      payload: {
        name: 'Created fixture',
        protocol: 'openai-chat',
        baseURL,
        apiKey: `\r\n${createdKey} \t`,
        models: [{ id: 'created-model', capabilities: ['text'] }],
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Created fixture', keyConfigured: true }),
      ]),
    );
    expectNoSecrets(created, [createdKey, textKey, speechKey, parserKey]);

    const deleted = await built.server.inject({
      method: 'DELETE',
      url: `/api/v1/settings/providers/${created.json().data.providers.find((provider: { name: string }) => provider.name === 'Created fixture').id}`,
    });
    expect(deleted.statusCode).toBe(200);
    expectNoSecrets(deleted, [createdKey, textKey, speechKey, parserKey]);

    const legacyGet = await built.server.inject('/api/v1/settings');
    expect(legacyGet.statusCode).toBe(200);
    expect(legacyGet.json().data).not.toHaveProperty('providers');
    expect(legacyGet.json().data).not.toHaveProperty('providersDeprecated');
    expectNoSecrets(legacyGet, [createdKey, textKey, speechKey, parserKey, legacyKey]);

    const legacyPatch = await built.server.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: { providers: { text: { apiKey: legacyKey } } },
    });
    expect(legacyPatch.statusCode).toBe(400);
    expectNoSecrets(legacyPatch, [createdKey, textKey, speechKey, parserKey, legacyKey]);
  });

  it('returns a sanitized failed test result for upstream errors', async () => {
    failureMode = 'auth';
    const response = await built.server.inject({
      method: 'POST',
      url: '/api/v1/settings/providers/provider-text/test',
      payload: { model: 'fixture-text' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      ok: false,
      durationMs: expect.any(Number),
      message: '模型服务认证失败，请检查密钥和模型访问权限。',
    });
    expectNoSecrets(response, [textKey, speechKey, parserKey]);
  });

  it('cancels the in-flight upstream request when the browser disconnects', async () => {
    failureMode = 'hang';
    const origin = await built.server.listen({ host: '127.0.0.1', port: 0 });
    const abort = new AbortController();
    const request = fetch(`${origin}/api/v1/settings/providers/provider-text/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fixture-text' }),
      signal: abort.signal,
    });
    await providerRequestStarted;
    abort.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await providerResponseClosed;
  });
});
