import type { JobHandler } from '../job-handler.js';
import { fetchVideo } from '../subtitle-ocr.js';

export const runVideoFetch: JobHandler = (context) =>
  fetchVideo(context.runtime, context.job, context.authoringProgress());
