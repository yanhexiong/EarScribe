import type { ClozeLevelView } from '@listening/contracts';
import type { Runtime } from './runtime.js';
import { readClozeLevelRows } from './cloze-level-read-model.js';

/** Reads the current replayed level only while its statistics source is ready. */
export function readClozeLearningLevel(
  runtime: Pick<Runtime, 'store'>,
  learnerId: string,
): ClozeLevelView {
  return runtime.store.readTransaction(() => {
    runtime.store.derivedRegistry.requireReady(runtime.store.db, ['statistics']);
    return readClozeLevelRows(runtime.store.db, learnerId);
  });
}
