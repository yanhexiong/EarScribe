import { subtitleTaskSchema } from '@listening/runtime';
import type { JobHandler } from '../job-handler.js';
import { createTaskSubtitleOcrEngine, runSubtitleOcrTask } from '../subtitle-ocr-task.js';

export const runSubtitleOcr: JobHandler = (context) => {
  const { runtime, job, adapters } = context;
  const engine =
    adapters.subtitleOcr ??
    createTaskSubtitleOcrEngine(
      runtime.dir,
      subtitleTaskSchema.parse(job.input),
      adapters.acousticAligner,
    );
  return runSubtitleOcrTask(
    runtime,
    job,
    engine,
    adapters.parser,
    adapters.acousticAligner,
    context.authoringProgress(),
  );
};
