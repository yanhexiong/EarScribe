import { acceptsKeylessChat, modelProviderEndpoint } from '@listening/contracts';
import { readLimited, requestError, responseSignal, validateConfig } from './openai-compatible.js';
import { ProviderError } from './types.js';

export interface TtsProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  voice?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface TtsSynthesisInput {
  input: string;
  voice?: string;
  speed?: number;
  format?: 'wav' | 'mp3';
  signal?: AbortSignal;
}

export interface TtsSynthesisResult {
  audio: Uint8Array;
  format: 'wav' | 'mp3';
  contentType: string;
}

export interface TtsProvider {
  readonly kind: 'tts';
  synthesize(input: TtsSynthesisInput): Promise<TtsSynthesisResult>;
}

const siliconFlowSystemVoices = new Set([
  'alex',
  'anna',
  'bella',
  'benjamin',
  'charles',
  'claire',
  'david',
  'diana',
]);

export function isSiliconFlowHost(hostname: string): boolean {
  return /(?:^|\.)siliconflow\.(?:cn|com)$/iu.test(hostname);
}

export function resolveTtsVoice(
  baseUrl: string,
  model: string,
  configuredVoice?: string,
  requestedVoice?: string,
): string | undefined {
  const raw = requestedVoice?.trim() || configuredVoice?.trim() || '';
  if (!isSiliconFlowHost(new URL(baseUrl).hostname)) return raw || 'alloy';
  if (siliconFlowSystemVoices.has(raw.toLowerCase())) return `${model}:${raw.toLowerCase()}`;
  if (raw) return raw;
  return model.toLowerCase().includes('cosyvoice') ? `${model}:alex` : undefined;
}

export function createOpenAICompatibleTtsProvider(config: TtsProviderConfig): TtsProvider {
  const baseUrl = validateConfig(config, acceptsKeylessChat(config.baseUrl));
  const endpoint = modelProviderEndpoint(baseUrl, 'openai-speech');
  const siliconFlow = isSiliconFlowHost(baseUrl.hostname);
  const send = config.fetchImpl ?? fetch;
  const headers = {
    'content-type': 'application/json',
    ...(config.apiKey.trim() ? { authorization: `Bearer ${config.apiKey}` } : {}),
  };

  return {
    kind: 'tts',
    async synthesize(input) {
      const signal = responseSignal(config.timeoutMs ?? 55_000, input.signal);
      let voice = resolveTtsVoice(config.baseUrl, config.model, config.voice, input.voice);
      let format = input.format ?? 'wav';
      try {
        while (true) {
          signal.throwIfAborted();
          const response = await send(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: config.model,
              input: input.input,
              ...(voice ? { voice } : {}),
              response_format: format,
              ...(input.speed ? { speed: input.speed } : {}),
            }),
            signal,
          });
          if (response.ok) {
            const audio = await readLimited(response, 32 * 1024 * 1024);
            signal.throwIfAborted();
            const prefix = new TextDecoder().decode(audio.subarray(0, 64));
            if (
              !audio.length ||
              /json|text\//iu.test(response.headers.get('content-type') ?? '') ||
              /^[\s\uFEFF]*[{["<]/u.test(prefix)
            )
              throw new ProviderError(
                'invalid_response',
                'Speech synthesis returned no valid audio.',
              );
            const wav =
              prefix.startsWith('RIFF') &&
              new TextDecoder().decode(audio.subarray(8, 12)) === 'WAVE';
            return {
              audio,
              format: wav ? 'wav' : 'mp3',
              contentType: wav ? 'audio/wav' : 'audio/mpeg',
            };
          }

          if (siliconFlow && !voice && response.status === 400) {
            const error = await readLimited(response, 16 * 1024).catch(() => new Uint8Array());
            if (/\bvoice\b/iu.test(new TextDecoder().decode(error))) {
              voice = `${config.model}:alex`;
              continue;
            }
          } else {
            await response.body?.cancel().catch(() => {});
          }
          if (format === 'wav' && (response.status === 400 || response.status === 415)) {
            format = 'mp3';
            continue;
          }
          // Upstream bodies may contain the request, including credentials and study text.
          throw new ProviderError(
            'http',
            `Speech synthesis provider returned HTTP ${response.status}.`,
            {
              retryable:
                response.status === 408 || response.status === 429 || response.status >= 500,
              status: response.status,
            },
          );
        }
      } catch (error) {
        input.signal?.throwIfAborted();
        if (signal.aborted) throw requestError(signal.reason);
        throw requestError(error);
      }
    },
  };
}
