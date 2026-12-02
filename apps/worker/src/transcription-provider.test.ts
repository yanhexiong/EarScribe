import { expect, it } from 'vitest';
import { ProviderError } from '@listening/providers';
import { speechFailureMessage } from './transcription-provider.js';
it.each([
  [new ProviderError('http', 'private diagnostic', { status: 402 }), '额度'],
  [new ProviderError('http', 'private diagnostic', { status: 401 }), '密钥'],
  [new ProviderError('timeout', 'private diagnostic'), '缩短转写范围'],
  [new ProviderError('invalid_response', 'private diagnostic'), '音频转写'],
])('maps speech provider failure to an actionable Chinese message', (error, expected) => {
  const message = speechFailureMessage(error);
  expect(message).toContain(expected);
  expect(message).not.toContain('private diagnostic');
});
