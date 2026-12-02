import type { JobHandler } from '../job-handler.js';
import { importLocal } from '../local-import.js';

export const runLocalImport: JobHandler = (context) =>
  importLocal(context.runtime, context.job, context.ingestionParser());
