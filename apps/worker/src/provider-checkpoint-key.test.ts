import { describe, expect, it } from 'vitest';
import { providerCheckpointFingerprint } from './provider-checkpoint-key.js';

describe('providerCheckpointFingerprint', () => {
  const identity = {
    protocol: 'openai-chat' as const,
    baseURL: 'https://provider.example/v1',
    model: 'text-model',
  };

  it('is deterministic for the same provider and changes with protocol, address, or model', () => {
    expect(providerCheckpointFingerprint(identity)).toBe(providerCheckpointFingerprint(identity));
    expect(providerCheckpointFingerprint({ ...identity, protocol: 'openai-responses' })).not.toBe(
      providerCheckpointFingerprint(identity),
    );
    expect(
      providerCheckpointFingerprint({ ...identity, baseURL: 'https://other.example/v1' }),
    ).not.toBe(providerCheckpointFingerprint(identity));
    expect(providerCheckpointFingerprint({ ...identity, model: 'other-model' })).not.toBe(
      providerCheckpointFingerprint(identity),
    );
  });
});
