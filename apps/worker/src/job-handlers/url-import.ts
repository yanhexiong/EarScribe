import type { JobHandler } from '../job-handler.js';
import { importUrl } from '../url-import.js';

export const runUrlImport: JobHandler = (context) =>
  importUrl(context.runtime, context.job, context.ingestionParser());
