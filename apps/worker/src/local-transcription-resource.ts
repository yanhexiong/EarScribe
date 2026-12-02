import { unlink } from 'node:fs/promises';
import {
  clipAudio,
  hasLocalAlignment,
  resolveLocalOcrCpuLayout,
  type Job,
  type LocalJsonLineProcess,
  type Runtime,
  type StoredMedia,
} from '@listening/runtime';
import type { AcousticAlignerPort } from '@listening/materials';
import type { LocalTranscriptionOutput } from '@listening/contracts';
import { DomainError, isEnglishSourceLanguage } from '@listening/domain';
import { ensureCtcAudioCache } from './ctc-audio-cache.js';
import { startAcousticPreparation, speechAcousticCpuBudget } from './local-acoustic-preparation.js';
import {
  recognizeRoutedSpeech,
  type LocalTranscriptionProgress,
  type ParsedLocalTranscriptionInput,
} from './local-transcription-recognition.js';
import {
  alignLocalTranscript,
  type LocalTranscriptionClip,
} from './local-transcription-alignment.js';
import {
  persistLocalTranscript,
  type LocalTranscriptionSource,
} from './local-transcription-persistence.js';
import { prepareLocalTranscript } from './local-transcription-text.js';

export interface TranscribeWithLocalResourcesInput {
  runtime: Runtime;
  job: Job;
  input: ParsedLocalTranscriptionInput;
  source: LocalTranscriptionSource;
  media: StoredMedia;
  acousticAligner: AcousticAlignerPort;
  modelDirectory: string | undefined;
  signal: AbortSignal;
  active(): void;
  progress: LocalTranscriptionProgress;
}

/** Owns the clip, emissions preparation, and worker for one local transcription. */
export async function transcribeWithLocalResources(
  input: TranscribeWithLocalResourcesInput,
): Promise<LocalTranscriptionOutput> {
  const {
    runtime,
    job,
    input: task,
    source,
    media,
    acousticAligner,
    modelDirectory,
    signal,
    active,
    progress,
  } = input;
  let clip: LocalTranscriptionClip | undefined;
  let cleanupClip = false;
  let preparation: ReturnType<typeof startAcousticPreparation> | undefined;
  let worker: LocalJsonLineProcess | undefined;
  try {
    const useWhisperTiming = runtime.desktop && !hasLocalAlignment(runtime.dir);
    const canPrepare =
      !useWhisperTiming && Boolean(acousticAligner.prepareEmissions) && task.language === 'en';
    const fullRange = task.startMs <= 0 && task.endMs >= media.durationMs;
    const cachedTrack =
      canPrepare && fullRange
        ? await ensureCtcAudioCache(runtime.dir, media, clipAudio, signal)
        : undefined;
    clip = cachedTrack
      ? { path: cachedTrack.path, offsetMs: 0 }
      : await clipAudio(runtime.dir, media, task.startMs, task.endMs, 'wav', signal);
    cleanupClip = !cachedTrack || cachedTrack.temporary;

    const cacheReady =
      canPrepare &&
      (await acousticAligner.hasPreparedEmissions?.({
        audioPath: clip.path,
        mediaId: media.id,
        signal,
      }));
    const cpu = speechAcousticCpuBudget(
      resolveLocalOcrCpuLayout().budget,
      canPrepare && !cacheReady,
    );
    const acousticPreparation = startAcousticPreparation(
      cpu.acousticThreads ? acousticAligner : { align: acousticAligner.align },
      {
        audioPath: clip.path,
        mediaId: media.id,
        signal,
        cpuThreads: Math.max(1, cpu.acousticThreads),
        windowWorkers: Math.max(1, cpu.acousticThreads),
      },
    );
    preparation = acousticPreparation;
    const recognized = await recognizeRoutedSpeech({
      dir: runtime.dir,
      threads: cpu.recognitionThreads,
      modelDirectory,
      audioPath: clip.path,
      input: task,
      signal,
      progress,
    });
    worker = recognized.worker;
    const { transcription, elapsedStarted } = recognized;
    active();
    const detectedLanguage = transcription.language ?? task.language;
    if (
      isEnglishSourceLanguage(source.material.language) &&
      detectedLanguage !== 'auto' &&
      !isEnglishSourceLanguage(detectedLanguage)
    )
      throw new DomainError(
        'validation_error',
        '识别出的语言与英语材料不匹配，未保存转写；请将材料语言改为实际语言后重试。',
      );
    progress(
      'local-speech-transcription',
      '本地语音转写',
      `已处理 ${(task.endMs - task.startMs) / 1000} 秒音频。`,
      (task.endMs - task.startMs) / 1000,
      (task.endMs - task.startMs) / 1000,
      undefined,
      'seconds',
    );

    const prepared = await prepareLocalTranscript({
      runtime,
      input: task,
      sourceRevisionId: source.revision?.id,
      transcription,
      clipOffsetMs: clip.offsetMs,
      progress,
    });
    const alignment = await alignLocalTranscript({
      prepared,
      acousticAligner,
      preparation: acousticPreparation,
      input: task,
      media,
      clip,
      useWhisperTiming,
      signal,
      active,
      progress,
    });
    return await persistLocalTranscript({
      runtime,
      job,
      input: task,
      source,
      prepared,
      alignment,
      elapsedStarted,
      active,
      progress,
    });
  } finally {
    if (preparation) await preparation.close();
    if (worker) await worker.shutdown(new Error('本地语音转写任务已结束'));
    if (cleanupClip && clip) await unlink(clip.path).catch(() => {});
  }
}
