import { setTimeout as delay } from 'node:timers/promises';

export function readWorkerIdleMs(value: string | undefined): number {
  const idleMs = Number(value);
  return /^\d+$/.test(value?.trim() ?? '') && Number.isSafeInteger(idleMs) ? idleMs : 0;
}

export async function runWorkerLoop(
  runOnce: () => Promise<boolean>,
  {
    idleMs,
    signal,
    onError,
  }: { idleMs: number; signal: AbortSignal; onError: (error: unknown) => void },
): Promise<void> {
  let idleSince = performance.now();
  while (!signal.aborted) {
    let wait: number;
    try {
      if (await runOnce()) {
        idleSince = performance.now();
        continue;
      }
      const remaining = idleMs > 0 ? idleMs - (performance.now() - idleSince) : Infinity;
      if (remaining <= 0) return;
      wait = Math.min(800, Math.ceil(remaining));
    } catch (error) {
      onError(error);
      idleSince = performance.now();
      wait = 2000;
    }
    await delay(wait, undefined, { signal }).catch((error: unknown) => {
      if (!signal.aborted) throw error;
    });
  }
}
