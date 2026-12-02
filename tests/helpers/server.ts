import { buildServer } from '../../apps/server/src/server.js';
import { drainDerivedDataForTest } from './derived-data.js';

export async function buildServerForTest(
  ...args: Parameters<typeof buildServer>
): Promise<Awaited<ReturnType<typeof buildServer>>> {
  const built = await buildServer(...args);
  drainDerivedDataForTest(built.runtime);
  return built;
}
