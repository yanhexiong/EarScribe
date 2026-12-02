import type { SubtitleOcrEngineKind } from '@listening/contracts';
import { createConfiguredSubtitleOcrEngine } from './api-subtitle-ocr.js';
import type { SubtitleOcrEngine } from './subtitle-ocr.js';
import { randomUUID } from 'node:crypto';
import { withLocalInferenceSlot } from './local-inference-slot.js';
import type { Runtime } from './runtime.js';

/** Serialize local trials so cancelling one client never kills another client's inference. */
export function createInteractiveSubtitleOcr(
  dir: string,
  override?: SubtitleOcrEngine,
  runtime?: Pick<Runtime, 'store'>,
) {
  const local = new Map<
    SubtitleOcrEngineKind,
    { engine: SubtitleOcrEngine; tail: Promise<void> }
  >();
  return {
    async run<T>(
      kind: SubtitleOcrEngineKind,
      signal: AbortSignal,
      operation: (engine: SubtitleOcrEngine) => Promise<T>,
    ): Promise<T> {
      signal.throwIfAborted();
      if (kind === 'api') {
        const engine =
          override ?? createConfiguredSubtitleOcrEngine(dir, kind, { timeoutMs: 45000 });
        try {
          return await operation(engine);
        } finally {
          if (!override) engine.close?.();
        }
      }
      let entry = local.get(kind);
      if (!entry) {
        entry = {
          engine: override ?? createConfiguredSubtitleOcrEngine(dir, kind),
          tail: Promise.resolve(),
        };
        local.set(kind, entry);
      }
      const localEntry = entry;
      const engine = localEntry.engine;
      const enqueue = () => {
        const result = localEntry.tail.then(() => {
          signal.throwIfAborted();
          return operation(engine);
        });
        localEntry.tail = result.then(
          () => {},
          () => {},
        );
        return result;
      };
      if (!runtime) return enqueue();
      return withLocalInferenceSlot(runtime, randomUUID(), signal, async (slotSignal) => {
        const abort = () => engine.close?.();
        slotSignal.addEventListener('abort', abort, { once: true });
        try {
          slotSignal.throwIfAborted();
          return await enqueue();
        } finally {
          slotSignal.removeEventListener('abort', abort);
        }
      });
    },
    close() {
      for (const entry of local.values()) if (entry.engine !== override) entry.engine.close?.();
      override?.close?.();
      local.clear();
    },
  };
}
