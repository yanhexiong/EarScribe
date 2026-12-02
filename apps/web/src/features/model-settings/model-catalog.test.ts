import { describe, expect, it } from 'vitest';
import type { PublicModelProviderRecord } from '@listening/contracts';
import { resolveProviderEndpoint } from '../../../../../packages/providers/src/openai-compatible';
import { featureOptions, optionValue, parseOptionValue, requestEndpoint } from './model-catalog';

describe('requestEndpoint', () => {
  it('matches the server for Chat Completions and audio, with or without the operation path', () => {
    for (const base of [
      'https://api.example.com/v1',
      'https://api.example.com/v1/',
      'https://api.example.com/v1/chat/completions',
      'https://api.example.com/v1/audio/transcriptions',
      'http://127.0.0.1:11434',
    ]) {
      expect(requestEndpoint('openai-chat', base)).toBe(
        resolveProviderEndpoint(base, 'chat/completions'),
      );
      expect(requestEndpoint('openai-audio', base)).toBe(
        resolveProviderEndpoint(base, 'audio/transcriptions'),
      );
    }
  });

  it('places Responses beside the base and Messages under /v1', () => {
    expect(requestEndpoint('openai-responses', 'https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/responses',
    );
    expect(requestEndpoint('anthropic-messages', 'https://api.anthropic.com')).toBe(
      'https://api.anthropic.com/v1/messages',
    );
    expect(requestEndpoint('anthropic-messages', 'https://gw.example/anthropic/v1/messages')).toBe(
      'https://gw.example/anthropic/v1/messages',
    );
  });

  it('replaces legacy operation paths under the same gateway without changing the host', () => {
    expect(requestEndpoint('openai-audio', 'https://gw.example/proxy/v1/chat/completions')).toBe(
      'https://gw.example/proxy/v1/audio/transcriptions',
    );
    expect(requestEndpoint('openai-chat', 'https://gw.example//tenant/v1/messages')).toBe(
      'https://gw.example//tenant/v1/chat/completions',
    );
  });

  it('rejects addresses the server would refuse', () => {
    expect(requestEndpoint('openai-chat', 'api.example.com')).toBeNull();
    expect(requestEndpoint('openai-chat', 'ftp://api.example.com')).toBeNull();
  });
});

describe('featureOptions', () => {
  const provider = (
    id: string,
    protocol: PublicModelProviderRecord['protocol'],
    models: PublicModelProviderRecord['models'],
  ): PublicModelProviderRecord => ({
    id,
    name: id,
    protocol,
    baseURL: 'https://api.example.com/v1',
    keyConfigured: true,
    models,
  });
  const providers = [
    provider('chat', 'openai-chat', [
      { id: 'text-only', capabilities: ['text'] },
      { id: 'sees', capabilities: ['text', 'vision'] },
    ]),
    provider('audio', 'openai-audio', [{ id: 'whisper', capabilities: ['speech'] }]),
    provider('odd', 'openai-chat', [{ id: 'mislabelled', capabilities: ['speech'] }]),
  ];

  it('offers only models whose capability and protocol fit the feature', () => {
    const models = (capability: 'text' | 'vision' | 'speech') =>
      featureOptions(providers, capability).flatMap((group) =>
        group.options.map((option) => option.model),
      );
    expect(models('text')).toEqual(['text-only', 'sees']);
    expect(models('vision')).toEqual(['sees']);
    expect(models('speech')).toEqual(['whisper']);
  });

  it('offers a single provider in all matching features through per-model transport overrides', () => {
    const mixed = provider('mixed', 'openai-chat', [
      { id: 'chat', capabilities: ['text'] },
      { id: 'vision', protocol: 'openai-responses', capabilities: ['text', 'vision'] },
      { id: 'asr', protocol: 'openai-audio', capabilities: ['speech'] },
      { id: 'mismatched-inherited', capabilities: ['speech'] },
    ]);
    const ids = (capability: 'text' | 'vision' | 'speech') =>
      featureOptions([mixed], capability).flatMap((group) =>
        group.options.map((model) => [group.providerId, model.model]),
      );
    expect(ids('text')).toEqual([
      ['mixed', 'chat'],
      ['mixed', 'vision'],
    ]);
    expect(ids('vision')).toEqual([['mixed', 'vision']]);
    expect(ids('speech')).toEqual([['mixed', 'asr']]);
  });

  it('round-trips option values that contain separators', () => {
    const value = optionValue('provider_1', 'org/model:latest · v2');
    expect(parseOptionValue(value)).toEqual({
      providerId: 'provider_1',
      model: 'org/model:latest · v2',
    });
    expect(parseOptionValue('')).toBeNull();
    expect(parseOptionValue('not json')).toBeNull();
  });
});
