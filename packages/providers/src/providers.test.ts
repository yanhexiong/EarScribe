import { describe, expect, it, vi } from 'vitest';
import {
  createOpenAICompatibleSpeechProvider,
  createOpenAICompatibleTextProvider,
  ProviderError,
} from './index.js';

describe('OpenAI-compatible text provider', () => {
  it('sends a separate configurable chat-completions request and parses structured JSON', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.model).toBe('text-model');
      expect(body.response_format).toMatchObject({
        type: 'json_schema',
        json_schema: { name: 'candidate-list', strict: true },
      });
      return new Response(
        JSON.stringify({
          id: 'request-1',
          model: 'text-model',
          choices: [{ finish_reason: 'stop', message: { content: '{"candidates":[]}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 8 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const provider = createOpenAICompatibleTextProvider(
      { baseUrl: 'https://provider.example/v1', apiKey: 'private-text-key', model: 'text-model' },
      fetcher,
    );
    const result = await provider.generateStructured({
      purpose: 'cloze-selection',
      instructions: 'Return structured candidate data.',
      input: 'A synthetic source sentence.',
      schemaName: 'candidate-list',
      schema: {
        type: 'object',
        required: ['candidates'],
        properties: { candidates: { type: 'array' } },
      },
    });

    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://provider.example/v1/chat/completions');
    expect(result).toMatchObject({
      data: { candidates: [] },
      model: 'text-model',
      responseId: 'request-1',
      usage: { prompt_tokens: 12 },
    });
  });

  it('keeps upstream secrets out of surfaced HTTP errors and classifies retryable status', async () => {
    const provider = createOpenAICompatibleTextProvider(
      { baseUrl: 'https://provider.example/v1', apiKey: 'must-not-leak', model: 'text-model' },
      async () =>
        new Response(JSON.stringify({ error: { message: 'must-not-leak' } }), { status: 429 }),
    );
    await expect(
      provider.generateStructured({
        purpose: 'test',
        instructions: 'Return JSON.',
        input: 'source',
        schemaName: 'result',
        schema: { type: 'object' },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProviderError &&
        error.kind === 'http' &&
        error.retryable &&
        !error.message.includes('must-not-leak'),
    );
  });

  it('accepts nested reasoning/cache usage and normalizes numeric counters', async () => {
    const provider = createOpenAICompatibleTextProvider(
      { baseUrl: 'https://provider.example/v1', apiKey: 'test-only', model: 'text-model' },
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
            usage: {
              prompt_tokens: 75,
              completion_tokens: 150,
              total_tokens: 225,
              completion_tokens_details: { reasoning_tokens: 130 },
              prompt_tokens_details: { cached_tokens: 32 },
              other_usage: null,
            },
          }),
          { status: 200 },
        ),
    );
    const result = await provider.generateStructured({
      purpose: 'test',
      instructions: 'Return JSON.',
      input: 'test',
      schemaName: 'result',
      schema: { type: 'object' },
    });
    expect(result.data).toEqual({ ok: true });
    expect(result.usage).toEqual({ prompt_tokens: 75, completion_tokens: 150, total_tokens: 225 });
  });

  it('reports a safe network error code without exposing request details', async () => {
    const provider = createOpenAICompatibleTextProvider(
      { baseUrl: 'https://provider.example/v1', apiKey: 'private-test-key', model: 'text-model' },
      async () => {
        throw new TypeError('fetch failed for private-test-key', {
          cause: { code: 'ECONNRESET', authorization: 'Bearer private-test-key' },
        });
      },
    );
    await expect(
      provider.generateStructured({
        purpose: 'test',
        instructions: 'Return JSON.',
        input: 'test',
        schemaName: 'result',
        schema: { type: 'object' },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProviderError &&
        error.kind === 'network' &&
        error.message.includes('ECONNRESET') &&
        !error.message.includes('private-test-key'),
    );
  });

  it('rejects an invalid provider URL or missing credential before making a request', () => {
    expect(() =>
      createOpenAICompatibleTextProvider({ baseUrl: 'file:///secret', apiKey: 'key', model: 'm' }),
    ).toThrow(ProviderError);
    expect(() =>
      createOpenAICompatibleTextProvider({
        baseUrl: 'https://provider.example/v1',
        apiKey: '',
        model: 'm',
      }),
    ).toThrow(ProviderError);
  });
});

describe('OpenAI-compatible speech provider', () => {
  it('uses a configured full transcription endpoint without appending the operation twice', async () => {
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ text: 'The lesson begins.' }), { status: 200 }),
    );
    const provider = createOpenAICompatibleSpeechProvider(
      {
        baseUrl: 'https://provider.example/compatible/v1/audio/transcriptions/',
        apiKey: 'test-only',
        model: 'custom-asr',
      },
      fetcher,
    );
    const result = await provider.transcribe({
      audio: new Uint8Array([1]),
      filename: 'test.mp3',
      contentType: 'audio/mpeg',
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://provider.example/compatible/v1/audio/transcriptions',
    );
    expect(result).toMatchObject({
      text: 'The lesson begins.',
      hasWordTimestamps: false,
      words: [],
      segments: [],
    });
  });
  it('requests whisper word timestamps and normalizes provider times to milliseconds', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body as FormData;
      expect(body.get('model')).toBe('whisper-1');
      expect(body.get('response_format')).toBe('verbose_json');
      expect(body.get('timestamp_granularities[]')).toBe('word');
      expect(body.get('language')).toBe('en');
      return new Response(
        JSON.stringify({
          text: 'Hello there.',
          words: [
            { word: 'Hello', start: 0.1, end: 0.5 },
            { word: 'there.', start: 0.55, end: 0.9 },
          ],
          segments: [{ text: 'Hello there.', start: 0.1, end: 0.9 }],
          usage: { seconds: 1 },
        }),
        { status: 200 },
      );
    });
    const provider = createOpenAICompatibleSpeechProvider(
      { baseUrl: 'https://provider.example/v1', apiKey: 'private-speech-key', model: 'whisper-1' },
      fetcher,
    );
    const result = await provider.transcribe({
      audio: new Uint8Array([1, 2, 3]),
      filename: 'a test.mp3',
      contentType: 'audio/mpeg',
      language: 'en',
    });
    expect(result).toMatchObject({
      text: 'Hello there.',
      hasWordTimestamps: true,
      words: [
        { word: 'Hello', startMs: 100, endMs: 500 },
        { word: 'there.', startMs: 550, endMs: 900 },
      ],
    });
    expect(result.segments[0]).toEqual({ text: 'Hello there.', startMs: 100, endMs: 900 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('does not claim timestamps for a configured model that returned none', async () => {
    const provider = createOpenAICompatibleSpeechProvider(
      { baseUrl: 'https://provider.example/v1', apiKey: 'key', model: 'other-transcriber' },
      async (_input, init) => {
        const body = init?.body as FormData;
        expect(body.get('response_format')).toBe('json');
        expect(body.get('timestamp_granularities[]')).toBeNull();
        return new Response(JSON.stringify({ text: 'No timestamp output.' }), { status: 200 });
      },
    );
    const result = await provider.transcribe({
      audio: new Uint8Array([7]),
      filename: 'clip.wav',
      contentType: 'audio/wav',
    });
    expect(result).toMatchObject({
      text: 'No timestamp output.',
      hasWordTimestamps: false,
      words: [],
    });
  });

  it('rejects an upstream transcription that echoes the configured API key', async () => {
    const apiKey = 'speech-provider-secret-0123456789';
    const provider = createOpenAICompatibleSpeechProvider(
      { baseUrl: 'https://provider.example/v1', apiKey, model: 'test-transcriber' },
      async () => new Response(JSON.stringify({ text: `transcript ${apiKey}` }), { status: 200 }),
    );
    await expect(
      provider.transcribe({
        audio: new Uint8Array([1]),
        filename: 'a.wav',
        contentType: 'audio/wav',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProviderError &&
        error.kind === 'invalid_response' &&
        !error.message.includes(apiKey),
    );
  });

  it('bounds audio uploads and maps provider timeout failures without exposing keys', async () => {
    const fetcher = vi.fn(async () => {
      throw new DOMException('abort', 'TimeoutError');
    });
    const provider = createOpenAICompatibleSpeechProvider(
      {
        baseUrl: 'https://provider.example/v1',
        apiKey: 'private-speech-key',
        model: 'whisper-1',
        maxUploadBytes: 2,
      },
      fetcher,
    );
    await expect(
      provider.transcribe({
        audio: new Uint8Array([1, 2, 3]),
        filename: 'clip.mp3',
        contentType: 'audio/mpeg',
      }),
    ).rejects.toMatchObject({ kind: 'unsupported_capability' });
    expect(fetcher).not.toHaveBeenCalled();

    const timeoutProvider = createOpenAICompatibleSpeechProvider(
      {
        baseUrl: 'https://provider.example/v1',
        apiKey: 'private-speech-key',
        model: 'whisper-1',
      },
      fetcher,
    );
    await expect(
      timeoutProvider.transcribe({
        audio: new Uint8Array([1]),
        filename: 'clip.mp3',
        contentType: 'audio/mpeg',
      }),
    ).rejects.toMatchObject({ kind: 'timeout', retryable: true });
  });
});
