import type { JobContext } from './job-context.js';

export interface JobHandler {
  (context: JobContext): Promise<unknown>;
}
