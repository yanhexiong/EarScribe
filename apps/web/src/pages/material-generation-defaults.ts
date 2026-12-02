import type { ServiceSettings } from '../api/types';
import type { ProviderStatus } from '../lib/provider-status';

export type { ProviderStatus } from '../lib/provider-status';

export function clozeRatioPercent(value: number) {
  return Math.max(5, Math.min(60, Math.round((value * 100) / 5) * 5));
}

/** The default hidden-word ratio from learning preferences; 20% when they cannot be read. */
export async function loadDefaultClozeRatio(
  readSettings: () => Promise<ServiceSettings>,
): Promise<number> {
  try {
    return clozeRatioPercent((await readSettings()).preferences.defaultClozeRatio);
  } catch {
    return 20;
  }
}
