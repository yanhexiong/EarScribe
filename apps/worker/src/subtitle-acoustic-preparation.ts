import { unlink } from 'node:fs/promises';
import {
  clipAudio,
  createConfiguredSubtitleOcrEngine,
  resolveLocalOcrCpuLayout,
  runtimeRecordDecoders,
  subtitleTaskSchema,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import { ensureCtcAudioCache } from './ctc-audio-cache.js';
import type { AcousticAlignerPort } from '@listening/materials';
import { startAcousticPreparation } from './local-acoustic-preparation.js';

export function createTaskSubtitleOcrEngine(
  dir: string,
  input: ReturnType<typeof subtitleTaskSchema.parse>,
  aligner: AcousticAlignerPort,
): SubtitleOcrEngine {
  return createConfiguredSubtitleOcrEngine(dir, input.engine, {
    reserveAcousticThread:
      Boolean(aligner.prepareEmissions) &&
      input.timing === 'align' &&
      resolveLocalOcrCpuLayout().budget >= 3,
  });
}

export async function prepareSubtitleAcoustics(
  runtime: Runtime,
  input: { materialId: string; mediaId: string; start: number; end: number },
  engine: SubtitleOcrEngine,
  aligner: AcousticAlignerPort,
  signal: AbortSignal,
  clipAudioFn: typeof clipAudio = clipAudio,
) {
  if (
    !aligner.prepareEmissions ||
    !engine.framePipelineCpu ||
    engine.framePipelineCpu.decodeThreads + engine.framePipelineCpu.ocrBudget >=
      engine.framePipelineCpu.totalBudget
  )
    return undefined;
  const media = runtime.store.get('media', input.mediaId, runtimeRecordDecoders.media);
  if (!media) throw new Error('材料音频文件不存在');
  const fullRange = input.start <= 0 && input.end >= media.durationMs;
  const track = fullRange
    ? await ensureCtcAudioCache(runtime.dir, media, clipAudioFn, signal)
    : undefined;
  const clip = track
    ? { path: track.path, offsetMs: 0 }
    : await clipAudioFn(
        runtime.dir,
        media,
        Math.max(0, input.start - 1000),
        Math.min(media.durationMs, input.end + 1000),
        'wav',
        signal,
      );
  const preparation = startAcousticPreparation(aligner, {
    audioPath: clip.path,
    mediaId: media.id,
    signal,
    cpuThreads: 1,
    windowWorkers: 1,
  });
  return {
    clip,
    ready: preparation.ready,
    async close() {
      await preparation.close();
      if (!track || track.temporary) await unlink(clip.path).catch(() => {});
    },
  };
}
