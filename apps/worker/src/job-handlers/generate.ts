import type { JobHandler } from '../job-handler.js';
import { runGenerationJob } from '../generation/run-generation-job.js';

export const runGeneration: JobHandler = runGenerationJob;
