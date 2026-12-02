import { createHash } from 'node:crypto';
import type { ModelProviderProtocol } from '@listening/contracts';

export interface ProviderCheckpointIdentity {
  protocol?: ModelProviderProtocol;
  baseURL: string;
  model: string;
}

export function providerCheckpointFingerprint(identity: ProviderCheckpointIdentity): string {
  return createHash('sha256')
    .update(JSON.stringify([identity.protocol ?? 'openai-chat', identity.baseURL, identity.model]))
    .digest('hex');
}
