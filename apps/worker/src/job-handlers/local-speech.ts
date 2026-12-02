import type { JobHandler } from '../job-handler.js';
import { runLocalSpeechTask } from '../local-speech-task.js';

export const runLocalSpeech: JobHandler = (context) =>
  runLocalSpeechTask(
    context.runtime,
    context.job,
    context.authoringProgress(),
    context.adapters.acousticAligner,
  );
