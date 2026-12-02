import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTextProvider,
  ProviderError,
  type ConfiguredTextProviderConfig,
  type JsonSchema,
  type StructuredGenerationRequest,
  type TextProtocol,
} from './index.js';

type FakeHandler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

const servers: Array<ReturnType<typeof createServer>> = [];
const apiKey = 'round37-provider-secret-0123456789';
const schema: JsonSchema = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: false,
};

const generationRequest: StructuredGenerationRequest = {
  purpose: 'provider contract test',
  instructions: 'Return the requested data.',
  input: 'Synthetic input',
  images: [{ dataUrl: 'data:image/png;base64,aGVsbG8=' }],
  schemaName: 'result',
  schema,
};

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

async function withFakeServer<T>(
  handler: FakeHandler,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  let handlerError: unknown;
  const server = createServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch((error: unknown) => {
      handlerError = error;
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  try {
    let result: T | undefined;
    let runError: unknown;
    try {
      result = await run(`http://127.0.0.1:${address.port}/v1`);
    } catch (error) {
      runError = error;
    }
    if (handlerError) throw handlerError;
    if (runError) throw runError;
    return result as T;
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          if (!server.listening) return resolve();
          server.close(() => resolve());
        }),
    ),
  );
});

function providerConfig(
  baseUrl: string,
  protocol: TextProtocol,
  structuredOutput: ConfiguredTextProviderConfig['structuredOutput'] = 'json_schema',
  timeoutMs = 1_000,
): ConfiguredTextProviderConfig {
  return { baseUrl, apiKey, model: 'local-test-model', protocol, structuredOutput, timeoutMs };
}

function providerBody(protocol: TextProtocol, data: unknown): Record<string, unknown> {
  const json = JSON.stringify(data);
  switch (protocol) {
    case 'openai-chat':
      return {
        id: 'chat-response-1',
        model: 'local-test-model',
        choices: [{ finish_reason: 'stop', message: { content: json } }],
        usage: { prompt_tokens: 4, completion_tokens: 2 },
      };
    case 'openai-responses':
      return {
        id: 'response-1',
        model: 'local-test-model',
        status: 'completed',
        output_text: json,
        usage: { input_tokens: 4, output_tokens: 2 },
      };
    case 'anthropic-messages':
      return {
        id: 'message-1',
        model: 'local-test-model',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: 'tool-use-1',
            name: 'listening_structured_output',
            input: data,
          },
        ],
        usage: { input_tokens: 4, output_tokens: 2 },
      };
  }
}

describe('configured text protocols', () => {
  it.each(['json_schema', 'json_object', 'prompt'] as const)(
    'sends Chat Completions structured output mode %s with image input',
    async (structuredOutput) => {
      await withFakeServer(
        async (request, response) => {
          expect(request.url).toBe('/v1/chat/completions');
          expect(request.headers.authorization).toBe(`Bearer ${apiKey}`);
          const body = await readBody(request);
          const messages = body.messages as Array<Record<string, unknown>>;
          const user = messages[1]?.content as Array<Record<string, unknown>>;
          expect(user[1]).toEqual({
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,aGVsbG8=', detail: 'high' },
          });
          if (structuredOutput === 'json_schema')
            expect(body.response_format).toMatchObject({
              type: 'json_schema',
              json_schema: { name: 'result', strict: true, schema },
            });
          if (structuredOutput === 'json_object')
            expect(body.response_format).toEqual({ type: 'json_object' });
          if (structuredOutput === 'prompt') {
            expect(body.response_format).toBeUndefined();
            expect(String(messages[0]?.content)).toContain(JSON.stringify(schema));
          }
          if (structuredOutput === 'json_object')
            expect(String(messages[0]?.content)).toContain('valid JSON object');
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(providerBody('openai-chat', { ok: true })));
        },
        async (baseUrl) => {
          const result = await createTextProvider(
            providerConfig(baseUrl, 'openai-chat', structuredOutput),
          ).generateStructured(generationRequest);
          expect(result.data).toEqual({ ok: true });
        },
      );
    },
  );

  it('uses Responses JSON schema and input_image blocks, then validates the returned JSON locally', async () => {
    await withFakeServer(
      async (request, response) => {
        expect(request.url).toBe('/v1/responses');
        expect(request.headers.authorization).toBe(`Bearer ${apiKey}`);
        const body = await readBody(request);
        expect(body.text).toMatchObject({
          format: { type: 'json_schema', name: 'result', strict: true, schema },
        });
        const input = body.input as Array<Record<string, unknown>>;
        const content = input[0]?.content as Array<Record<string, unknown>>;
        expect(content[1]).toEqual({
          type: 'input_image',
          image_url: 'data:image/png;base64,aGVsbG8=',
          detail: 'high',
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(providerBody('openai-responses', { ok: true })));
      },
      async (baseUrl) => {
        const result = await createTextProvider(
          providerConfig(baseUrl, 'openai-responses'),
        ).generateStructured(generationRequest);
        expect(result).toMatchObject({ data: { ok: true }, responseId: 'response-1' });
      },
    );
  });

  it('uses Messages strict tool output and base64 image blocks', async () => {
    await withFakeServer(
      async (request, response) => {
        expect(request.url).toBe('/v1/messages');
        expect(request.headers['x-api-key']).toBe(apiKey);
        expect(request.headers['anthropic-version']).toBe('2026-10-21');
        const body = await readBody(request);
        expect(body.tools).toEqual([
          {
            name: 'listening_structured_output',
            description: 'Return structured provider contract test data.',
            input_schema: schema,
            strict: true,
          },
        ]);
        expect(body.tool_choice).toEqual({
          type: 'tool',
          name: 'listening_structured_output',
          disable_parallel_tool_use: true,
        });
        const messages = body.messages as Array<Record<string, unknown>>;
        const content = messages[0]?.content as Array<Record<string, unknown>>;
        expect(content[1]).toEqual({
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' },
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(providerBody('anthropic-messages', { ok: true })));
      },
      async (baseUrl) => {
        const result = await createTextProvider(
          providerConfig(baseUrl, 'anthropic-messages'),
        ).generateStructured(generationRequest);
        expect(result).toMatchObject({ data: { ok: true }, responseId: 'message-1' });
      },
    );
  });

  it.each(['openai-chat', 'openai-responses', 'anthropic-messages'] as const)(
    '%s rejects a response that violates the requested schema',
    async (protocol) => {
      await withFakeServer(
        (_request, response) => {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(providerBody(protocol, { ok: 'not a boolean' })));
        },
        async (baseUrl) => {
          await expect(
            createTextProvider(providerConfig(baseUrl, protocol)).generateStructured(
              generationRequest,
            ),
          ).rejects.toMatchObject({ kind: 'invalid_response' });
        },
      );
    },
  );

  it.each(['openai-chat', 'openai-responses', 'anthropic-messages'] as const)(
    '%s maps HTTP failures consistently and does not expose a secret request id',
    async (protocol) => {
      await withFakeServer(
        (_request, response) => {
          response.writeHead(429, {
            'content-type': 'application/json',
            'retry-after': '2',
            'x-request-id': `id-${apiKey}-suffix`,
            'request-id': `id-${apiKey}-suffix`,
          });
          response.end(JSON.stringify({ error: { message: apiKey } }));
        },
        async (baseUrl) => {
          let thrown: unknown;
          try {
            await createTextProvider(providerConfig(baseUrl, protocol)).generateStructured(
              generationRequest,
            );
          } catch (error) {
            thrown = error;
          }
          expect(thrown).toBeInstanceOf(ProviderError);
          expect(thrown).toMatchObject({
            kind: 'http',
            retryable: true,
            status: 429,
            retryAfterMs: 2_000,
            requestId: null,
          });
          expect((thrown as Error).message).not.toContain(apiKey);
        },
      );
    },
  );

  it.each(['openai-chat', 'openai-responses', 'anthropic-messages'] as const)(
    '%s maps a local upstream timeout without leaking request details',
    async (protocol) => {
      await withFakeServer(
        () => undefined,
        async (baseUrl) => {
          const provider = createTextProvider(
            providerConfig(baseUrl, protocol, 'json_schema', 100),
          );
          let thrown: unknown;
          try {
            await provider.generateStructured(generationRequest);
          } catch (error) {
            thrown = error;
          }
          expect(thrown).toBeInstanceOf(ProviderError);
          expect(thrown).toMatchObject({ kind: 'timeout', retryable: true });
          expect((thrown as Error).message).not.toContain(apiKey);
        },
      );
    },
    5_000,
  );

  it('does not return, log, or retain a key echoed in successful structured data', async () => {
    await withFakeServer(
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: { content: JSON.stringify({ ok: true, token: apiKey }) },
              },
            ],
          }),
        );
      },
      async (baseUrl) => {
        await expect(
          createTextProvider(providerConfig(baseUrl, 'openai-chat')).generateStructured({
            ...generationRequest,
            schema: { type: 'object' },
          }),
        ).rejects.toMatchObject({ kind: 'invalid_response' });
      },
    );
  });
});
