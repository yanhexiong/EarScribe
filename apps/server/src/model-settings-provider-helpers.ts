import { DomainError } from '@listening/domain';
import type { ModelProviderRecord } from '@listening/contracts';
import { readModelSettings } from '@listening/runtime';

export function findProvider(dir: string, providerId: string): ModelProviderRecord {
  const provider = readModelSettings(dir).providers.find((item) => item.id === providerId);
  if (!provider) throw new DomainError('not_found', '服务商不存在');
  return provider;
}
