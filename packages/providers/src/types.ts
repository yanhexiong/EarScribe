export type JsonSchema = Record<string, unknown>;

export type TextProtocol = 'openai-chat' | 'openai-responses' | 'anthropic-messages';
export type StructuredOutputMode = 'json_schema' | 'json_object' | 'prompt';

export interface TextProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Omitted on the legacy API; the old constructor continues to default to Chat Completions. */
  protocol?: TextProtocol;
  structuredOutput?: StructuredOutputMode;
}

export interface ConfiguredTextProviderConfig extends TextProviderConfig {
  protocol: TextProtocol;
  structuredOutput: StructuredOutputMode;
}

export interface SpeechProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxUploadBytes?: number;
  timestampMode?: 'auto' | 'word' | 'none';
}

export interface StructuredGenerationRequest {
  purpose: string;
  instructions: string;
  input: string;
  /** Ordered images for multimodal structured requests; omitted for text-only tasks. */
  images?: Array<{ dataUrl: string }>;
  schemaName: string;
  schema: JsonSchema;
  signal?: AbortSignal;
}

export interface StructuredGenerationResult {
  data: unknown;
  model: string;
  responseId: string | null;
  finishReason: string | null;
  usage: Record<string, number> | null;
}

export interface SpeechWord {
  word: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
}

export interface SpeechTranscriptionInput {
  audio: Uint8Array;
  filename: string;
  contentType: string;
  language?: string;
  prompt?: string;
  signal?: AbortSignal;
}

export interface SpeechTranscriptionResult {
  text: string;
  words: SpeechWord[];
  segments: Array<{ text: string; startMs: number; endMs: number }>;
  hasWordTimestamps: boolean;
  model: string;
  usage: Record<string, number> | null;
}

export interface TextProvider {
  readonly kind: 'text';
  generateStructured(request: StructuredGenerationRequest): Promise<StructuredGenerationResult>;
}

export interface SpeechProvider {
  readonly kind: 'speech';
  transcribe(input: SpeechTranscriptionInput): Promise<SpeechTranscriptionResult>;
}

export type ProviderErrorKind =
  'configuration' | 'timeout' | 'network' | 'http' | 'invalid_response' | 'unsupported_capability';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status: number | null;
  readonly requestId: string | null;
  readonly retryAfterMs: number | null;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    options: {
      retryable?: boolean;
      status?: number | null;
      requestId?: string | null;
      retryAfterMs?: number | null;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'ProviderError';
    this.kind = kind;
    this.retryable = options.retryable ?? false;
    this.status = options.status ?? null;
    this.requestId = options.requestId ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}
