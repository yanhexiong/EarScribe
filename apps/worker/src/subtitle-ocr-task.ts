import { withLocalInferenceSlot } from '@listening/runtime';
import { subtitleOcr } from './subtitle-ocr.js';
import { jobAbortScope } from './job-abort-scope.js';

/** A whole local video holds the slot, including gaps between checkpointed batches. */
export async function runSubtitleOcrTask(...args: Parameters<typeof subtitleOcr>) {
  const [runtime, job, engine, , , progress] = args;
  if (!engine.cleanupLocalText) return subtitleOcr(...args);
  const scope = jobAbortScope(runtime, job);
  try {
    return await withLocalInferenceSlot(
      runtime,
      job,
      scope.signal,
      async (signal) => {
        const abort = () => engine.close?.();
        signal.addEventListener('abort', abort, { once: true });
        try {
          signal.throwIfAborted();
          return await subtitleOcr(...args);
        } finally {
          signal.removeEventListener('abort', abort);
          await engine.shutdown?.();
        }
      },
      () => progress('local-queue', '排队中', '等待其他本地 OCR 或语音转写任务完成'),
    );
  } finally {
    scope.close();
  }
}

export { createTaskSubtitleOcrEngine } from './subtitle-acoustic-preparation.js';
