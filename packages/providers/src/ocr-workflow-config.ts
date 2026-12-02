import { ProviderError } from './types.js';
import type { MineruOcrConfig, MineruOcrProviderOptions } from './ocr.js';

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_MAX_POLLS = 400;
const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export interface MineruOcrWorkflowConfig {
  baseUrl: URL;
  timeoutMs: number;
  pollIntervalMs: number;
  maxPolls: number;
  maxUploadBytes: number;
}

function positiveLimit(
  value: number | undefined,
  fallback: number,
  label: string,
  maximum: number,
  allowZero = false,
): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit < (allowZero ? 0 : 1) || limit > maximum)
    throw new ProviderError('configuration', `${label} is outside the supported range.`);
  return limit;
}

function validateBaseUrl(config: MineruOcrConfig): URL {
  if (!config.apiKey.trim())
    throw new ProviderError('configuration', 'OCR API key is not configured.');
  if (!config.model.trim())
    throw new ProviderError('configuration', 'OCR model is not configured.');
  let baseUrl: URL;
  try {
    baseUrl = new URL(config.baseURL);
  } catch {
    throw new ProviderError('configuration', 'OCR service base URL is invalid.');
  }
  if (
    !['https:', 'http:'].includes(baseUrl.protocol) ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash
  )
    throw new ProviderError(
      'configuration',
      'OCR service base URL must be an HTTP(S) URL without credentials, query, or fragment.',
    );
  baseUrl.pathname = baseUrl.pathname.replace(/\/+$/u, '') + '/';
  return baseUrl;
}

export function validateMineruOcrWorkflowConfig(
  config: MineruOcrConfig,
  options: MineruOcrProviderOptions,
): MineruOcrWorkflowConfig {
  return {
    baseUrl: validateBaseUrl(config),
    pollIntervalMs: positiveLimit(
      options.pollIntervalMs,
      DEFAULT_POLL_INTERVAL_MS,
      'OCR poll interval',
      60_000,
      true,
    ),
    timeoutMs: positiveLimit(options.timeoutMs, DEFAULT_TIMEOUT_MS, 'OCR timeout', 20 * 60_000),
    maxPolls: positiveLimit(options.maxPolls, DEFAULT_MAX_POLLS, 'OCR poll limit', 10_000),
    maxUploadBytes: positiveLimit(
      options.maxUploadBytes,
      DEFAULT_MAX_UPLOAD_BYTES,
      'OCR upload limit',
      200 * 1024 * 1024,
    ),
  };
}
