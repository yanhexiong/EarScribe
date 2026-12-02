import Fastify, { type FastifyRequest, type HTTPMethods } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@listening/storage';
import type { Runtime } from '@listening/runtime';
import { registerTextProcessingRoutes } from './text-processing-routes.js';

function buildApi() {
  const store = new SqliteStore(':memory:', () => ({}));
  const app = Fastify({ logger: false });
  app.setErrorHandler((error, _request, reply) => {
    const code = (error as Error & { code?: string }).code ?? 'validation_error';
    return reply.code(code === 'conflict' ? 409 : 400).send({
      error: { code, message: error instanceof Error ? error.message : 'Invalid request' },
    });
  });
  const route = (
    method: HTTPMethods,
    url: string,
    handler: (request: FastifyRequest) => unknown | Promise<unknown>,
  ) => app.route({ method, url: '/api/v1' + url, handler: (request) => handler(request) });
  registerTextProcessingRoutes(route, {
    store,
    dir: '/tmp/text-processing-test',
  } as unknown as Runtime);
  return { app, store };
}

describe('text-processing HTTP routes', () => {
  let built: ReturnType<typeof buildApi> | undefined;

  afterEach(async () => {
    await built?.app.close();
    built?.store.close();
    built = undefined;
  });

  it('reads defaults, saves validated rules, and rejects stale versions with 409', async () => {
    built = buildApi();
    const initialResponse = await built.app.inject('/api/v1/text-processing');
    expect(initialResponse.statusCode).toBe(200);
    const initial = initialResponse.json();
    expect(initial).toMatchObject({
      schemaVersion: 1,
      version: 1,
      splitOnCommas: true,
      maxSentenceWords: 25,
    });

    const saved = await built.app.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: {
        expectedVersion: 1,
        splitOnCommas: false,
        maxSentenceWords: 6,
        rules: [
          {
            id: 'lesson-heading',
            name: '课程开场标题',
            enabled: true,
            scope: 'document_start',
            match: { type: 'leading_lines', text: 'Episode:', lineCount: 2 },
            metadataKey: 'episode',
          },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      version: 2,
      splitOnCommas: false,
      maxSentenceWords: 6,
      rules: [{ id: 'lesson-heading', match: { type: 'leading_lines', lineCount: 2 } }],
    });

    const olderClient = await built.app.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: { expectedVersion: 2, splitOnCommas: true, rules: [] },
    });
    expect(olderClient.statusCode).toBe(200);
    expect(olderClient.json()).toMatchObject({ version: 3, maxSentenceWords: 6 });

    const stale = await built.app.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: { expectedVersion: 1, splitOnCommas: true, rules: [] },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('conflict');
  });

  it('previews cleaning without saving the supplied preview configuration', async () => {
    built = buildApi();
    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/v1/text-processing/preview',
      payload: {
        text: 'Narrator: First line, second line.\nAnother sentence.',
        split: false,
        config: { rules: [] },
      },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      bodyText: expect.any(String),
      metadata: expect.any(Array),
      segments: expect.arrayContaining([expect.objectContaining({ text: expect.any(String) })]),
      warnings: expect.any(Array),
    });
    expect(built.store.get('textProcessing', 'config')).toBeUndefined();
    expect((await built.app.inject('/api/v1/text-processing')).json().version).toBe(1);
  });

  it('previews material options with saved cleanup rules and supports cleanup-only mode', async () => {
    built = buildApi();
    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/v1/text-processing/preview',
      payload: {
        text: 'First sentence. Second sentence, and a long continuation.',
        split: false,
        processingOptions: { splitOnCommas: true, maxSentenceWords: 1 },
      },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().segments).toEqual([
      { text: 'First sentence. Second sentence, and a long continuation.' },
    ]);
    expect(built.store.get('textProcessing', 'config')).toBeUndefined();
  });

  it('saves audio processing with parser rules and preserves it when an older client omits audio', async () => {
    built = buildApi();
    const audio = {
      enabled: true,
      noiseDb: -45,
      minSilenceMs: 4000,
      paddingMs: 250,
      defaultAction: 'keep',
    };
    const saved = await built.app.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: { expectedVersion: 1, splitOnCommas: true, rules: [], audio },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().audio).toEqual(audio);
    const oldClient = await built.app.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: { expectedVersion: 2, splitOnCommas: false, rules: [] },
    });
    expect(oldClient.json().audio).toEqual(audio);
    const bad = await built.app.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: {
        expectedVersion: 3,
        splitOnCommas: true,
        rules: [],
        audio: { ...audio, minSilenceMs: 1000, paddingMs: 600 },
      },
    });
    expect(bad.statusCode).toBe(400);
    expect((await built.app.inject('/api/v1/text-processing')).json().version).toBe(3);
  });

  it('rejects executable or malformed rule fields in both saved settings and preview', async () => {
    built = buildApi();
    const invalid = {
      id: 'bad-rule',
      name: 'Bad rule',
      enabled: true,
      scope: 'document_start',
      match: { type: 'prefix', text: 'Intro:', regex: '.*' },
      metadataKey: 'speaker',
    };
    const saved = await built.app.inject({
      method: 'PUT',
      url: '/api/v1/text-processing',
      payload: { expectedVersion: 1, splitOnCommas: true, rules: [invalid] },
    });
    expect(saved.statusCode).toBe(400);

    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/v1/text-processing/preview',
      payload: { text: 'Intro: Hello.', config: { splitOnCommas: true, rules: [invalid] } },
    });
    expect(preview.statusCode).toBe(400);
    expect(built.store.get('textProcessing', 'config')).toBeUndefined();
  });
});
