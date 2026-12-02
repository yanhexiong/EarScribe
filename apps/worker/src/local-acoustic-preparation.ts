import type { AcousticAlignerPort, AcousticAlignmentProgress } from '@listening/materials';

/** Text-independent work belongs to the same cancellation scope as recognition. */
export function startAcousticPreparation(
  aligner: AcousticAlignerPort,
  input: {
    audioPath: string;
    mediaId: string;
    signal: AbortSignal;
    cpuThreads: number;
    windowWorkers: number;
    onProgress?: (event: AcousticAlignmentProgress) => void;
  },
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([input.signal, controller.signal]);
  // Observe failures immediately; alignment retains its existing explicit fallback policy.
  const settled = (aligner.prepareEmissions?.({ ...input, signal }) ?? Promise.resolve()).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return {
    async ready() {
      const result = await settled;
      input.signal.throwIfAborted();
      return result;
    },
    async close() {
      controller.abort(new Error('识别任务已结束，停止后台声学准备。'));
      await settled;
    },
  };
}

/** Reserve actual cores rather than giving both concurrent engines the full budget. */
export function speechAcousticCpuBudget(budget: number, enabled: boolean) {
  const acousticThreads = enabled && budget >= 2 ? Math.min(2, Math.floor(budget / 4) || 1) : 0;
  return { recognitionThreads: budget - acousticThreads, acousticThreads };
}
