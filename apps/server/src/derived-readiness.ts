import type { DerivedRebuildingEnvelope } from '@listening/contracts';
import type { Runtime } from '@listening/runtime';
import { DerivedNotReadyError } from '@listening/storage';

/** Throws DerivedNotReadyError while one of the named read models is rebuilding. */
export function requireDerivedReadiness(runtime: Runtime, names: readonly string[]): void {
  runtime.store.readTransaction(() =>
    runtime.store.derivedRegistry.requireReady(runtime.store.db, names),
  );
}

/**
 * A rebuilding read model is an expected state, not a failure: answer 200 with no data and the
 * progress, so clients cannot mistake it for an empty result and the network log stays clean.
 */
export function derivedRebuildingEnvelope(
  error: unknown,
  requestId: string,
): DerivedRebuildingEnvelope | null {
  if (!(error instanceof DerivedNotReadyError)) return null;
  return { data: null, rebuilding: { ...error.details, message: error.message }, requestId };
}
