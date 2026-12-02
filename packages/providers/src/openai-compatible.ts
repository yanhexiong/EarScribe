import { z } from 'zod';
import { acceptsKeylessChat, modelProviderEndpoint } from '@listening/contracts';
import type {
  SpeechProviderConfig,
  SpeechTranscriptionInput,
  SpeechTranscriptionResult,
  SpeechWord,
  StructuredGenerationRequest,
  StructuredGenerationResult,
  TextProviderConfig,
} from './types.js';
import { ProviderError } from './types.js';

type FetchLike = typeof fetch;
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value?.trim()) return null;
  const numeric = Number(value);
  const delay = Number.isFinite(numeric) ? numeric * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.max(0, delay) : null;
}

export function safeProviderRequestId(value: string | null, apiKey: string): string | null {
  return value && (!apiKey || !value.includes(apiKey)) ? value : null;
}

export function safeProviderData<T>(value: T, apiKey: string): T {
  if (containsSecret(value, apiKey)) {
    throw new ProviderError(
      'invalid_response',
      'Provider response contained sensitive provider configuration.',
    );
  }
  return value;
}

function containsSecret(value: unknown, apiKey: string): boolean {
  if (!apiKey) return false;
  if (typeof value === 'string') return value.includes(apiKey);
  if (Array.isArray(value)) return value.some((item) => containsSecret(item, apiKey));
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).some(
      ([key, item]) => key.includes(apiKey) || containsSecret(item, apiKey),
    );
  return false;
}

const ChatResponseSchema = z
  .object({
    id: z.string().optional(),
    model: z.string().optional(),
    choices: z
      .array(
        z
          .object({
            finish_reason: z.string().nullable().optional(),
            message: z
              .object({
                content: z
                  .union([
                    z.string(),
                    z.array(z.object({ type: z.string(), text: z.string().optional() })),
                  ])
                  .nullable()
                  .optional(),
                refusal: z.string().nullable().optional(),
              })
              .passthrough(),
          })
          .passthrough(),
      )
      .min(1),
    // Compatible endpoints may include nested reasoning/cache usage breakdowns.
    usage: z.record(z.string(), z.unknown()).nullish(),
  })
  .passthrough();

const TranscriptionResponseSchema = z
  .object({
    text: z.string().optional(),
    words: z
      .array(
        z
          .object({
            word: z.string().optional(),
            text: z.string().optional(),
            start: z.number(),
            end: z.number(),
            confidence: z.number().nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
    segments: z
      .array(z.object({ text: z.string(), start: z.number(), end: z.number() }).passthrough())
      .optional(),
    usage: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export function positiveLimit(
  value: number | undefined,
  fallback: number,
  label: string,
  maximum: number,
): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > maximum) {
    throw new ProviderError('configuration', `${label} is outside the supported range.`);
  }
  return limit;
}

export function validateConfig(
  config: { baseUrl: string; apiKey: string; model: string },
  allowKeyless = false,
): URL {
  if (!allowKeyless && !config.apiKey.trim())
    throw new ProviderError('configuration', 'Provider API key is not configured.');
  if (!config.model.trim())
    throw new ProviderError('configuration', 'Provider model is not configured.');
  let baseUrl: URL;
  try {
    baseUrl = new URL(config.baseUrl);
  } catch {
    throw new ProviderError('configuration', 'Provider base URL is invalid.');
  }
  if (
    !['https:', 'http:'].includes(baseUrl.protocol) ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash
  ) {
    throw new ProviderError(
      'configuration',
      'Provider base URL must be an HTTP(S) URL without credentials, query, or fragment.',
    );
  }
  return baseUrl;
}

/** Accept either an API base URL or its explicit supported operation endpoint. */
export function resolveProviderEndpoint(baseUrl: string | URL, path: string): string {
  if (path === 'chat/completions') return modelProviderEndpoint(baseUrl, 'openai-chat');
  if (path === 'audio/transcriptions') return modelProviderEndpoint(baseUrl, 'openai-audio');
  if (path === 'models') return modelProviderEndpoint(baseUrl, 'openai-chat', 'models');
  const parsed = new URL(baseUrl);
  const prefix = parsed.pathname.replace(/\/+$/u, '');
  const suffix = '/' + path.replace(/^\/+/, '');
  parsed.pathname = prefix.endsWith(suffix) ? prefix : prefix + suffix;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function responseSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

export async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new ProviderError(
      'invalid_response',
      'Provider response exceeded the configured size limit.',
    );
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ProviderError(
          'invalid_response',
          'Provider response exceeded the configured size limit.',
        );
      }
      chunks.push(value);
    }
  } catch (error) {
    throw requestError(error);
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  const bytes = await readLimited(response, maxBytes);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new ProviderError('invalid_response', 'Provider returned an unreadable response.');
  }
}

export function requestError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return new ProviderError('timeout', 'Provider request timed out.', { retryable: true });
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new ProviderError('network', 'Provider request was cancelled.', { retryable: true });
  }
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  const suffix =
    typeof code === 'string' && /^[A-Z_][A-Z0-9_]{0,60}$/.test(code) ? ` (${code})` : '';
  return new ProviderError('network', `Provider could not be reached${suffix}.`, {
    retryable: true,
  });
}

export function validateStructuredJson(
  value: unknown,
  schema: import('./types.js').JsonSchema,
  apiKey: string,
): unknown {
  safeProviderData(value, apiKey);
  let validator: z.ZodType;
  try {
    validator = z.fromJSONSchema(schema);
  } catch {
    throw new ProviderError('configuration', 'Structured output schema is invalid.');
  }
  const parsed = validator.safeParse(value);
  if (!parsed.success) {
    throw new ProviderError(
      'invalid_response',
      'Text provider response did not match the requested JSON schema.',
    );
  }
  return safeProviderData(parsed.data, apiKey);
}

export function usageFrom(
  value: Record<string, unknown> | null | undefined,
): Record<string, number> | null {
  if (!value) return null;
  const numericValues = Object.entries(value).filter(
    ([, count]) => typeof count === 'number' && Number.isFinite(count),
  );
  return numericValues.length > 0
    ? Object.fromEntries(numericValues as Array<[string, number]>)
    : null;
}

export function completionText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(
        (part): part is { type: string; text: string } =>
          typeof part === 'object' &&
          part !== null &&
          'text' in part &&
          typeof part.text === 'string',
      )
      .map((part) => part.text)
      .join('');
  }
  return '';
}

export function createOpenAICompatibleTextProvider(
  config: TextProviderConfig,
  fetcher: FetchLike = fetch,
): import('./types.js').TextProvider {
  const baseUrl = validateConfig(config, acceptsKeylessChat(config.baseUrl));
  const timeoutMs = positiveLimit(config.timeoutMs, 60_000, 'Text provider timeout', 10 * 60_000);
  const maxResponseBytes = positiveLimit(
    config.maxResponseBytes,
    2 * 1024 * 1024,
    'Text provider response limit',
    64 * 1024 * 1024,
  );
  return {
    kind: 'text',
    async generateStructured(
      request: StructuredGenerationRequest,
    ): Promise<StructuredGenerationResult> {
      const responseFormat = chatResponseFormat(request, config.structuredOutput ?? 'json_schema');
      let response: Response;
      try {
        response = await fetcher(resolveProviderEndpoint(baseUrl, 'chat/completions'), {
          method: 'POST',
          headers: {
            ...(config.apiKey.trim() ? { authorization: `Bearer ${config.apiKey}` } : {}),
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            model: config.model,
            messages: [
              {
                role: 'system',
                content: chatSystemPrompt(request, config.structuredOutput ?? 'json_schema'),
              },
              {
                role: 'user',
                content: request.images?.length
                  ? [
                      { type: 'text', text: request.input },
                      ...request.images.map((image) => ({
                        type: 'image_url',
                        image_url: { url: image.dataUrl, detail: 'high' },
                      })),
                    ]
                  : request.input,
              },
            ],
            ...(responseFormat ? { response_format: responseFormat } : {}),
          }),
          signal: responseSignal(timeoutMs, request.signal),
        });
      } catch (error) {
        throw requestError(error);
      }
      if (!response.ok) {
        throw new ProviderError('http', `Text provider returned HTTP ${response.status}.`, {
          retryable: response.status === 408 || response.status === 429 || response.status >= 500,
          status: response.status,
          retryAfterMs: parseRetryAfter(response.headers.get('retry-after')),
          requestId: safeProviderRequestId(
            response.headers.get('x-request-id') ?? response.headers.get('request-id'),
            config.apiKey,
          ),
        });
      }
      const parsed = ChatResponseSchema.safeParse(await readJson(response, maxResponseBytes));
      if (!parsed.success)
        throw new ProviderError(
          'invalid_response',
          'Text provider response did not match the expected format.',
        );
      const choice = parsed.data.choices[0];
      const message = choice?.message;
      if (message?.refusal)
        throw new ProviderError(
          'unsupported_capability',
          'Text provider refused the structured generation request.',
        );
      if (choice?.finish_reason === 'length')
        throw new ProviderError('invalid_response', 'Text provider response was truncated.');
      const content = completionText(message?.content);
      if (!content)
        throw new ProviderError(
          'invalid_response',
          'Text provider returned no structured content.',
        );
      let data: unknown;
      try {
        data = JSON.parse(content) as unknown;
      } catch {
        throw new ProviderError(
          'invalid_response',
          'Text provider returned content that was not valid JSON.',
        );
      }
      data = validateStructuredJson(data, request.schema, config.apiKey);
      const result: StructuredGenerationResult = {
        data,
        model: parsed.data.model ?? config.model,
        responseId: safeProviderRequestId(parsed.data.id ?? null, config.apiKey),
        finishReason: choice?.finish_reason ?? null,
        usage: usageFrom(parsed.data.usage),
      };
      return safeProviderData(result, config.apiKey);
    },
  };
}

function chatSystemPrompt(
  request: StructuredGenerationRequest,
  outputMode: NonNullable<TextProviderConfig['structuredOutput']>,
): string {
  const prefix = `Purpose: ${request.purpose}\n\n${request.instructions}`;
  if (outputMode === 'json_object') return `${prefix}\n\nReturn one valid JSON object.`;
  if (outputMode !== 'prompt') return prefix;
  return `${prefix}\n\nReturn one JSON value matching this schema named ${request.schemaName}:\n${JSON.stringify(request.schema)}`;
}

function chatResponseFormat(
  request: StructuredGenerationRequest,
  outputMode: NonNullable<TextProviderConfig['structuredOutput']>,
): Record<string, unknown> | undefined {
  if (outputMode === 'prompt') return undefined;
  if (outputMode === 'json_object') return { type: 'json_object' };
  return {
    type: 'json_schema',
    json_schema: {
      name: request.schemaName,
      strict: true,
      schema: request.schema,
    },
  };
}

function sanitizedFilename(name: string): string {
  const trimmed = name.replace(/[\\/\0\r\n]/g, '_').slice(0, 180);
  return trimmed || 'audio.bin';
}

function secondsToMs(value: number): number {
  return Math.round(value * 1000);
}

export function createOpenAICompatibleSpeechProvider(
  config: SpeechProviderConfig,
  fetcher: FetchLike = fetch,
): import('./types.js').SpeechProvider {
  const baseUrl = validateConfig(config);
  const timeoutMs = positiveLimit(
    config.timeoutMs,
    180_000,
    'Speech provider timeout',
    30 * 60_000,
  );
  const maxResponseBytes = positiveLimit(
    config.maxResponseBytes,
    4 * 1024 * 1024,
    'Speech provider response limit',
    64 * 1024 * 1024,
  );
  const maxUploadBytes = positiveLimit(
    config.maxUploadBytes,
    25 * 1024 * 1024,
    'Speech provider upload limit',
    512 * 1024 * 1024,
  );
  return {
    kind: 'speech',
    async transcribe(input: SpeechTranscriptionInput): Promise<SpeechTranscriptionResult> {
      if (input.audio.byteLength === 0)
        throw new ProviderError('configuration', 'Audio input is empty.');
      if (input.audio.byteLength > maxUploadBytes) {
        throw new ProviderError(
          'unsupported_capability',
          'Audio input exceeds the configured upload size limit.',
        );
      }
      const timestampMode = config.timestampMode ?? 'auto';
      const requestWordTimestamps =
        timestampMode === 'word' || (timestampMode === 'auto' && config.model === 'whisper-1');
      const form = new FormData();
      form.set(
        'file',
        new Blob([new Uint8Array(input.audio)], { type: input.contentType }),
        sanitizedFilename(input.filename),
      );
      form.set('model', config.model);
      if (requestWordTimestamps) {
        form.set('response_format', 'verbose_json');
        form.append('timestamp_granularities[]', 'word');
      } else {
        form.set('response_format', 'json');
      }
      if (input.language) form.set('language', input.language);
      if (input.prompt) form.set('prompt', input.prompt);

      let response: Response;
      try {
        response = await fetcher(resolveProviderEndpoint(baseUrl, 'audio/transcriptions'), {
          method: 'POST',
          headers: { authorization: `Bearer ${config.apiKey}`, accept: 'application/json' },
          body: form,
          signal: responseSignal(timeoutMs, input.signal),
        });
      } catch (error) {
        throw requestError(error);
      }
      if (!response.ok) {
        throw new ProviderError('http', `Speech provider returned HTTP ${response.status}.`, {
          retryable: response.status === 408 || response.status === 429 || response.status >= 500,
          status: response.status,
          retryAfterMs: parseRetryAfter(response.headers.get('retry-after')),
          requestId: safeProviderRequestId(
            response.headers.get('x-request-id') ?? response.headers.get('request-id'),
            config.apiKey,
          ),
        });
      }
      const responseBody = safeProviderData(
        await readJson(response, maxResponseBytes),
        config.apiKey,
      );
      const parsed = TranscriptionResponseSchema.safeParse(responseBody);
      if (!parsed.success)
        throw new ProviderError(
          'invalid_response',
          'Speech provider response did not match the expected format.',
        );
      const words: SpeechWord[] = (parsed.data.words ?? [])
        .map((word) => ({
          word: word.word ?? word.text ?? '',
          startMs: secondsToMs(word.start),
          endMs: secondsToMs(word.end),
          confidence: word.confidence ?? null,
        }))
        .filter((word) => word.word.length > 0 && word.startMs >= 0 && word.endMs > word.startMs);
      const segments = (parsed.data.segments ?? [])
        .filter((segment) => segment.start >= 0 && segment.end > segment.start)
        .map((segment) => ({
          text: segment.text,
          startMs: secondsToMs(segment.start),
          endMs: secondsToMs(segment.end),
        }));
      const result: SpeechTranscriptionResult = {
        text: parsed.data.text ?? '',
        words,
        segments,
        hasWordTimestamps: words.length > 0,
        model: config.model,
        usage: usageFrom(parsed.data.usage),
      };
      return safeProviderData(result, config.apiKey);
    },
  };
}
