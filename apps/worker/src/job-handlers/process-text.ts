import type { JobHandler } from '../job-handler.js';
import { reprocessMaterial } from '../process-material.js';

export const runTextProcessing: JobHandler = (context) =>
  reprocessMaterial(
    context.runtime,
    context.job,
    context.adapters.parser,
    context.materialProcessingConfig(),
  );
