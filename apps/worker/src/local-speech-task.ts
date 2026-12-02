import type { Job, Runtime } from '@listening/runtime';
import type { AcousticAlignerPort } from '@listening/materials';
import { downloadLocalModel } from './local-model-download.js';
import { localTranscribe, type LocalTranscriptionProgress } from './local-transcription.js';

export function runLocalSpeechTask(
  runtime: Runtime,
  job: Job,
  progress: LocalTranscriptionProgress,
  acousticAligner: AcousticAlignerPort,
) {
  if (job.type === 'local_transcribe')
    return localTranscribe(runtime, job, progress, acousticAligner);
  if (job.type === 'local_model_download') return downloadLocalModel(runtime, job, progress);
  throw new Error('不支持的本地语音任务类型');
}
