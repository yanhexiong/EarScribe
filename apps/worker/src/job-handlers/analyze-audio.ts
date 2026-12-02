import type { JobHandler } from '../job-handler.js';
import { analyzeAudioJob } from '../audio-analysis.js';

export const runAudioAnalysis: JobHandler = (context) =>
  analyzeAudioJob(context, context.materialProcessingConfig());
