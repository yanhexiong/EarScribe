import type { JobHandler } from '../job-handler.js';
import { importSource } from '../source-jobs.js';

export const runSourceImport: JobHandler = (context) =>
  importSource(context.runtime, context.job, context.ingestionParser());
