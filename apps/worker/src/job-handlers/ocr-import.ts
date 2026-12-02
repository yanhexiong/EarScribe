import type { JobHandler } from '../job-handler.js';
import { importOcr } from '../ocr-import.js';

export const runOcrImport: JobHandler = (context) =>
  importOcr(context.runtime, context.job, context.ingestionParser());
