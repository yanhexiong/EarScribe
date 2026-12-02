import { z } from 'zod';
import { modelProviderEndpoint } from '@listening/contracts';
import { createOpenAICompatibleTextProvider } from './openai-compatible.js';
import {
  parseRetryAfter,
  positiveLimit,
  readJson,
  requestError,
  responseSignal,
  safeProviderData,
  safeProviderRequestId,
  usageFrom,
  validateConfig,
  validateStructuredJson,
} from './openai-compatible.js';
import { ProviderError } from './types.js';
import type {
  ConfiguredTextProviderConfig,
  JsonSchema,
  StructuredGenerationRequest,
  StructuredGenerationResult,
  TextProvider,
} from './types.js';

type FetchLike = typeof fetch;

const ResponsesResultSchema = z
  .object({
    id: z.string().optional(),
    model: z.string().optional(),
    status: z.string().optional(),
    output_text: z.string().optional(),
    output: z.array(z.unknown()).optional(),
    incomplete_details: z.object({ reason: z.string().optional() }).passthrough().nullish(),
    usage: z.record(z.string(), z.unknown()).nullish(),
  })
  .passthrough();

const AnthropicMessageSchema = z
  .object({
    id: z.string().optional(),
    type: z.string().optional(),
    role: z.string().optional(),
    model: z.string().optional(),
    stop_reason: z.string().nullable().optional(),
    content: z.array(z.record(z.string(), z.unknown())).optional(),
    usage: z.record(z.string(), z.unknown()).nullish(),
  })
  .passthrough();

const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ANTHROPIC_API_VERSION = '2026-10-21';
const ANTHROPIC_TOOL_NAME = 'listening_structured_output';

/** Creates the text adapter selected by the configured wire protocol. */
export function createTextProvider(
  config: ConfiguredTextProviderConfig,
  fetcher: FetchLike = fetch,
): TextProvider {
  switch (config.protocol) {
    case 'openai-chat':
      return createOpenAICompatibleTextProvider(config, fetcher);
    case 'openai-responses':
      return createResponsesTextProvider(config, fetcher);
    case 'anthropic-messages':
      return createAnthropicMessagesTextProvider(config, fetcher);
  }
}

function requestLimits(config: ConfiguredTextProviderConfig) {
  return {
    timeoutMs: positiveLimit(config.timeoutMs, 60_000, 'Text provider timeout', 10 * 60_000),
    maxResponseBytes: positiveLimit(
      config.maxResponseBytes,
      DEFAULT_MAX_RESPONSE_BYTES,
      'Text provider response limit',
      64 * 1024 * 1024,
    ),
  };
}

function providerInstructions(request: StructuredGenerationRequest): string {
  return `Purpose: ${request.purpose}\n\n${request.instructions}\n\nReturn one JSON value matching the requested schema.`;
}

function responseUserContent(
  request: StructuredGenerationRequest,
): string | Array<Record<string, unknown>> {
  if (!request.images?.length) return request.input;
  return [
    { type: 'input_text', text: request.input },
    ...request.images.map((image) => ({
      type: 'input_image',
      image_url: image.dataUrl,
      detail: 'high',
    })),
  ];
}

function anthropicUserContent(
  request: StructuredGenerationRequest,
): string | Array<Record<string, unknown>> {
  if (!request.images?.length) return request.input;
  return [
    { type: 'text', text: request.input },
    ...request.images.map((image) => ({ type: 'image', source: base64ImageSource(image.dataUrl) })),
  ];
}

function base64ImageSource(dataUrl: string): Record<string, string> {
  const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/iu.exec(
    dataUrl,
  );
  if (!match) {
    throw new ProviderError(
      'unsupported_capability',
      'Messages image input must be a base64 JPEG, PNG, GIF, or WebP data URL.',
    );
  }
  try {
    atob(match[2]!);
  } catch {
    throw new ProviderError('configuration', 'Messages image input is not valid base64.');
  }
  return { type: 'base64', media_type: match[1]!.toLowerCase(), data: match[2]! };
}

function parseJsonText(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new ProviderError('invalid_response', 'Text provider returned invalid JSON.');
  }
}

function responseText(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .flatMap((item) => {
      if (typeof item !== 'object' || item === null || !('content' in item)) return [];
      return Array.isArray(item.content) ? item.content : [];
    })
    .flatMap((part) => {
      if (
        typeof part === 'object' &&
        part !== null &&
        'type' in part &&
        part.type === 'output_text' &&
        'text' in part &&
        typeof part.text === 'string'
      )
        return [part.text];
      return [];
    })
    .join('');
}

function anthropicToolInput(content: readonly Record<string, unknown>[] | undefined): unknown {
  const tool = content?.find(
    (item) => item.type === 'tool_use' && item.name === ANTHROPIC_TOOL_NAME,
  );
  if (!tool || !('input' in tool))
    throw new ProviderError(
      'invalid_response',
      'Messages provider returned no structured tool input.',
    );
  return tool.input;
}

async function postJson(
  fetcher: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: responseSignal(timeoutMs, signal),
    });
  } catch (error) {
    throw requestError(error);
  }
}

function assertSuccessfulResponse(response: Response, serviceName: string, apiKey: string): void {
  if (response.ok) return;
  throw new ProviderError('http', `${serviceName} returned HTTP ${response.status}.`, {
    retryable: response.status === 408 || response.status === 429 || response.status >= 500,
    status: response.status,
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after')),
    requestId: safeProviderRequestId(
      response.headers.get('x-request-id') ?? response.headers.get('request-id'),
      apiKey,
    ),
  });
}

function makeResult(input: {
  data: unknown;
  schema: JsonSchema;
  apiKey: string;
  model: string;
  responseId: string | null;
  finishReason: string | null;
  usage: Record<string, number> | null;
}): StructuredGenerationResult {
  const data = validateStructuredJson(input.data, input.schema, input.apiKey);
  const result: StructuredGenerationResult = {
    data,
    model: input.model,
    responseId: input.responseId === input.apiKey ? null : input.responseId,
    finishReason: input.finishReason,
    usage: input.usage,
  };
  return safeProviderData(result, input.apiKey);
}

function createResponsesTextProvider(
  config: ConfiguredTextProviderConfig,
  fetcher: FetchLike,
): TextProvider {
  const baseURL = validateConfig(config);
  const { timeoutMs, maxResponseBytes } = requestLimits(config);
  return {
    kind: 'text',
    async generateStructured(request): Promise<StructuredGenerationResult> {
      const response = await postJson(
        fetcher,
        modelProviderEndpoint(baseURL, 'openai-responses'),
        { authorization: `Bearer ${config.apiKey}` },
        {
          model: config.model,
          instructions: providerInstructions(request),
          input: [{ role: 'user', content: responseUserContent(request) }],
          text: {
            format: {
              type: 'json_schema',
              name: request.schemaName,
              strict: true,
              schema: request.schema,
            },
          },
        },
        timeoutMs,
        request.signal,
      );
      assertSuccessfulResponse(response, 'Responses provider', config.apiKey);
      const parsed = ResponsesResultSchema.safeParse(await readJson(response, maxResponseBytes));
      if (!parsed.success)
        throw new ProviderError(
          'invalid_response',
          'Responses provider returned an invalid response.',
        );
      if (parsed.data.status && parsed.data.status !== 'completed') {
        if (parsed.data.incomplete_details?.reason === 'content_filter')
          throw new ProviderError(
            'unsupported_capability',
            'Responses provider blocked this request.',
          );
        throw new ProviderError(
          'invalid_response',
          'Responses provider returned an incomplete response.',
        );
      }
      const text = parsed.data.output_text || responseText(parsed.data.output);
      if (!text)
        throw new ProviderError(
          'invalid_response',
          'Responses provider returned no structured content.',
        );
      const data = parseJsonText(text);
      const usage = parsed.data.usage ? usageFrom(parsed.data.usage) : null;
      return makeResult({
        data,
        schema: request.schema,
        apiKey: config.apiKey,
        model: parsed.data.model ?? config.model,
        responseId: parsed.data.id ?? null,
        finishReason: parsed.data.incomplete_details?.reason ?? parsed.data.status ?? null,
        usage,
      });
    },
  };
}

function createAnthropicMessagesTextProvider(
  config: ConfiguredTextProviderConfig,
  fetcher: FetchLike,
): TextProvider {
  const baseURL = validateConfig(config);
  const { timeoutMs, maxResponseBytes } = requestLimits(config);
  return {
    kind: 'text',
    async generateStructured(request): Promise<StructuredGenerationResult> {
      const response = await postJson(
        fetcher,
        modelProviderEndpoint(baseURL, 'anthropic-messages'),
        { 'x-api-key': config.apiKey, 'anthropic-version': ANTHROPIC_API_VERSION },
        {
          model: config.model,
          max_tokens: 4096,
          system: providerInstructions(request),
          messages: [{ role: 'user', content: anthropicUserContent(request) }],
          tools: [
            {
              name: ANTHROPIC_TOOL_NAME,
              description: `Return structured ${request.purpose} data.`,
              input_schema: request.schema,
              strict: true,
            },
          ],
          tool_choice: {
            type: 'tool',
            name: ANTHROPIC_TOOL_NAME,
            disable_parallel_tool_use: true,
          },
        },
        timeoutMs,
        request.signal,
      );
      assertSuccessfulResponse(response, 'Messages provider', config.apiKey);
      const parsed = AnthropicMessageSchema.safeParse(await readJson(response, maxResponseBytes));
      if (!parsed.success)
        throw new ProviderError(
          'invalid_response',
          'Messages provider returned an invalid response.',
        );
      if (parsed.data.stop_reason === 'refusal')
        throw new ProviderError(
          'unsupported_capability',
          'Messages provider refused the structured request.',
        );
      if (parsed.data.stop_reason === 'max_tokens')
        throw new ProviderError('invalid_response', 'Messages provider response was truncated.');
      const data = anthropicToolInput(parsed.data.content);
      const usage = parsed.data.usage ? usageFrom(parsed.data.usage) : null;
      return makeResult({
        data,
        schema: request.schema,
        apiKey: config.apiKey,
        model: parsed.data.model ?? config.model,
        responseId: parsed.data.id ?? null,
        finishReason: parsed.data.stop_reason ?? null,
        usage,
      });
    },
  };
}
