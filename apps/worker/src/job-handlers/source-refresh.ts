import type { JobHandler } from '../job-handler.js';
import { refreshSource } from '../source-jobs.js';

export const runSourceRefresh: JobHandler = (context) =>
  refreshSource(context.runtime, context.job);
