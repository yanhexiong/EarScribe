import type { JobHandler } from '../job-handler.js';
import { summarizeSession } from '../generation/summarize-session.js';

export const runErrorSummary: JobHandler = (context) =>
  summarizeSession(context.runtime, context.job, context.adapters.text, {
    external: (step, operation) => context.external(step, operation),
    checkpoint: (key, value) => context.checkpoint(key, value),
  });
