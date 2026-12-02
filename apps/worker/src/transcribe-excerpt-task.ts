import { resolveFeatureModel, type Job, type Runtime, type clipAudio } from '@listening/runtime';
import type { SpeechProvider } from '@listening/providers';
import { transcribeExcerpt, type ExcerptProgressReporter } from './transcribe-excerpt.js';
import type { WorkerSpeechProviderConfig } from './worker-adapters.js';

export async function runTranscribeExcerptTask(
  runtime: Runtime,
  job: Job,
  createSpeech: (config: WorkerSpeechProviderConfig) => SpeechProvider,
  clip: typeof clipAudio,
  progress: ExcerptProgressReporter,
) {
  const config = resolveFeatureModel(runtime.dir, 'speech').legacyConfig;
  return transcribeExcerpt(runtime, job, createSpeech(config), {
    clipAudio: clip,
    model: config.model,
    progress,
  });
}
