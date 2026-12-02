import type { JobHandler } from '../job-handler.js';
import { libraryExport } from '../library-export.js';

export const runLibraryExport: JobHandler = (context) =>
  libraryExport(context.runtime, context.job, context.adapters.text, context.authoringProgress());
