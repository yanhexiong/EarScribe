import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { StoredMedia } from '@listening/runtime';
import { planTranscriptionChunks, type TranscriptionChunk } from '../transcription-chunks.js';
import { transcribeAudioChunk } from '../transcription-provider.js';
import type { TranscribedChunk } from '../merge-transcriptions.js';
import type { ValidatedGeneration } from './types.js';

interface SavedPlan {
  chunks: TranscriptionChunk[];
  warnings: string[];
}

export async function planAudioTranscription(
  generation: ValidatedGeneration,
  media: StoredMedia,
  startMs: number,
  endMs: number,
): Promise<SavedPlan> {
  const { job, adapters, operations, transcriptionSettings } = generation;
  if (!generation.shouldTranscribe) {
    operations.progress('transcription', '复用现有原文，跳过音频转写', {
      status: 'skipped',
      detail: '当前任务只执行音文定位',
    });
    return { chunks: [], warnings: [] };
  }

  operations.progress('plan-transcription', '寻找停顿并规划带上下文的音频块');
  const planKey = transcriptionPlanKey(media, startMs, endMs, transcriptionSettings);
  const savedPlan = job.checkpoints[planKey] as SavedPlan | undefined;
  if (savedPlan) {
    operations.finishStep(
      'plan-transcription',
      `${savedPlan.chunks.length} 个音频块；优先停顿边界，边界两侧各保留最多 5 秒上下文`,
    );
    return savedPlan;
  }

  const warnings: string[] = [];
  let pauses: Array<{ startMs: number; endMs: number }> = [];
  if (endMs - startMs > 120_000) {
    const controller = new AbortController();
    const cancellation = setInterval(() => {
      try {
        generation.runtime.jobs.assertActive(job.id, job.runId);
      } catch {
        controller.abort();
      }
    }, 250);
    try {
      pauses = await adapters.speechPauses(
        {
          mediaId: media.id,
          audioPath: join(generation.runtime.dir, 'media', media.filename),
          durationMs: media.durationMs,
        },
        {
          signal: controller.signal,
          onProgress: (event) =>
            operations.progress('plan-transcription', '寻找语音停顿', {
              measuredProgress: event.progress ?? undefined,
              processedMs: event.processedMs ?? undefined,
              durationMs: media.durationMs,
              detail: '只用于选择转写边界，不删除音频或设置自动跳过',
            }),
        },
      );
    } catch (error) {
      generation.runtime.jobs.assertActive(job.id, job.runId);
      warnings.push(
        '语音停顿检测失败，已改用带重叠上下文的分块：' +
          (error instanceof Error ? error.message : '未知错误'),
      );
    } finally {
      clearInterval(cancellation);
    }
  }

  const plan = {
    chunks: planTranscriptionChunks({
      startMs,
      endMs,
      pauses,
      chunkSeconds: transcriptionSettings.chunkSeconds,
    }),
    warnings,
  };
  operations.checkpoint(planKey, plan);
  operations.finishStep(
    'plan-transcription',
    `${plan.chunks.length} 个音频块；优先停顿边界，边界两侧各保留最多 5 秒上下文`,
  );
  return plan;
}

export async function transcribeAudioChunks(
  generation: ValidatedGeneration,
  media: StoredMedia,
  chunks: TranscriptionChunk[],
): Promise<TranscribedChunk[]> {
  const { adapters, job, operations, runtime, transcriptionSettings } = generation;
  if (!chunks.length) return [];
  const speechConfig = generation.configs.speech;
  if (!speechConfig) throw new Error('请先配置语音转写服务');
  const result: TranscribedChunk[] = [];
  for (const chunk of chunks) {
    runtime.jobs.assertActive(job.id, job.runId);
    const chunkNumber = chunk.index + 1;
    const chunkKey = transcriptionChunkKey(
      media,
      speechConfig.protocol ?? 'openai-audio',
      speechConfig.baseURL,
      speechConfig.model,
      transcriptionSettings.language,
      chunk,
    );
    const wasCached = Boolean(job.checkpoints[chunkKey]);
    operations.progress(
      `transcription-${chunk.index}`,
      `转写音频分块 ${chunkNumber}/${chunks.length}`,
      {
        completedUnits: chunk.index,
        totalUnits: chunks.length,
        unit: 'count',
        unitLabel: '分块',
        detail: `含上下文 ${(chunk.startMs / 1000).toFixed(1)}–${(chunk.endMs / 1000).toFixed(1)} 秒；${chunk.boundaryAfter?.kind === 'pause' ? '在停顿附近衔接' : chunk.boundaryAfter ? '连续语音，使用重叠上下文衔接' : '末尾音频块'}`,
      },
    );
    const transcription = await operations.external(chunkKey, () =>
      transcribeAudioChunk({
        dir: runtime.dir,
        media,
        startMs: chunk.startMs,
        endMs: chunk.endMs,
        language: transcriptionSettings.language,
        model: speechConfig.model,
        provider: adapters.speech(speechConfig),
        clipAudio: adapters.clipAudio,
        assertActive: () => runtime.jobs.assertActive(job.id, job.runId),
      }),
    );
    result.push({ chunk, result: transcription });
    operations.progress(
      `transcription-${chunk.index}`,
      `转写音频分块 ${chunkNumber}/${chunks.length}`,
      {
        status: 'completed',
        completedUnits: chunkNumber,
        totalUnits: chunks.length,
        unit: 'count',
        unitLabel: '分块',
        detail: `${wasCached ? '复用检查点' : '转写完成'}；本块返回 ${transcription.words.length} 个词级时间戳`,
      },
    );
  }
  return result;
}

function transcriptionPlanKey(
  media: StoredMedia,
  startMs: number,
  endMs: number,
  settings: ValidatedGeneration['transcriptionSettings'],
): string {
  return (
    'transcription-plan-' +
    createHash('sha256')
      .update(
        JSON.stringify({
          strategy: 'pause-overlap-v1',
          media: media.sha256,
          start: startMs,
          end: endMs,
          ...settings,
        }),
      )
      .digest('hex')
  );
}

function transcriptionChunkKey(
  media: StoredMedia,
  protocol: string,
  providerUrl: string,
  model: string,
  language: string,
  chunk: TranscriptionChunk,
): string {
  return (
    'transcription-' +
    createHash('sha256')
      .update(
        JSON.stringify({
          strategy: 'pause-overlap-v1',
          media: media.sha256,
          protocol,
          provider: providerUrl,
          model,
          language,
          chunk,
        }),
      )
      .digest('hex')
  );
}
