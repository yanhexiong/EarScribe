import type { JobHandler } from '../job-handler.js';
import { runTranscribeExcerptTask } from '../transcribe-excerpt-task.js';

export const runTranscriptionExcerpt: JobHandler = (context) => {
  const { runtime, job, adapters } = context;
  return runTranscribeExcerptTask(runtime, job, adapters.speech, adapters.clipAudio, {
    start: (key, label, detail) => context.progress(key, label, { detail }),
    complete: (key, detail) => context.finishStep(key, detail),
  });
};
