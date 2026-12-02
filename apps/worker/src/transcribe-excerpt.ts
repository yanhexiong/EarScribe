import { z } from 'zod';
import { transcribeExcerptInputSchema, runtimeRecordDecoders } from '@listening/runtime';
import { readFile, unlink } from 'node:fs/promises';
import type { TranscribeExcerptTaskInput, TranscribeExcerptTaskOutput } from '@listening/contracts';
import { ProviderError, type SpeechProvider } from '@listening/providers';
import { clipAudio, type Job, type Runtime, type StoredMedia } from '@listening/runtime';

type ClipAudio = typeof clipAudio;

export interface ExcerptProgressReporter {
  start(key: string, label: string, detail?: string): void;
  complete(key: string, detail?: string): void;
}

export interface TranscribeExcerptOptions {
  clipAudio: ClipAudio;
  progress: ExcerptProgressReporter;
  model: string;
}

function validateTarget(
  runtime: Runtime,
  job: Job,
): {
  input: TranscribeExcerptTaskInput;
  media: StoredMedia;
  language: string;
} {
  const input = transcribeExcerptInputSchema.parse(job.input);
  const state = runtime.store.read({ aggregate: 'revision', id: input.materialRevisionId });
  const material = state.materials.find((item) => item.id === input.materialId);
  if (!material || material.archivedAt) throw new Error('材料不存在或已删除');
  if (!material.mediaId) throw new Error('材料没有可用于识别的音频');
  const revision = state.materialRevisions.find((item) => item.id === input.materialRevisionId);
  if (!revision || revision.materialId !== material.id)
    throw new Error('文本版本不存在或不属于此材料');
  const media = runtime.store.get('media', material.mediaId, runtimeRecordDecoders.media);
  if (!media) throw new Error('材料音频文件不存在');
  if (input.endMs > media.durationMs) throw new Error('音频范围超出材料时长');

  const all = state.segments
    .filter((segment) => segment.revisionId === revision.id)
    .sort((a, b) => a.ordinal - b.ordinal);
  const byId = new Map(all.map((segment) => [segment.id, segment]));
  const selected = input.segmentIds.map((id) => {
    const segment = byId.get(id);
    if (!segment) throw new Error('所选句子不属于当前文本版本');
    return segment;
  });
  const ordered = [...selected].sort((a, b) => a.ordinal - b.ordinal);
  if (ordered.some((segment) => segment.excludedFromExercises))
    throw new Error('所选范围包含不可练习的句子');
  if (new Set(input.segmentIds).size !== input.segmentIds.length)
    throw new Error('所选句子不能重复');
  if (
    ordered.some(
      (segment, index) => index > 0 && segment.ordinal !== ordered[index - 1]!.ordinal + 1,
    )
  )
    throw new Error('请选择同一文本版本中连续的可练习句子');

  return {
    input: { ...input, segmentIds: ordered.map((segment) => segment.id) },
    media,
    language: material.language,
  };
}

function cachedOutput(job: Job): TranscribeExcerptTaskOutput | undefined {
  const result = z
    .object({
      materialId: z.string(),
      revisionId: z.string(),
      segmentIds: z.array(z.string()),
      startMs: z.number(),
      endMs: z.number(),
      text: z.string().trim().min(1),
      model: z.string(),
    })
    .safeParse(job.checkpoints.transcribeExcerptOutput);
  if (!result.success) return undefined;
  const output = result.data;
  const input = job.input;
  return output.materialId === input.materialId &&
    output.revisionId === input.materialRevisionId &&
    output.startMs === input.startMs &&
    output.endMs === input.endMs &&
    JSON.stringify(output.segmentIds) === JSON.stringify(input.segmentIds)
    ? output
    : undefined;
}

export async function transcribeExcerpt(
  runtime: Runtime,
  job: Job,
  speech: SpeechProvider,
  options: TranscribeExcerptOptions,
): Promise<TranscribeExcerptTaskOutput> {
  const existing = cachedOutput(job);
  if (existing) {
    options.progress.start('restore-candidate', '恢复已保存的候选转写结果');
    options.progress.complete('restore-candidate', '复用与当前任务参数匹配的候选结果');
    return existing;
  }

  options.progress.start('validate-excerpt', '校验所选句子与音频范围');
  const target = validateTarget(runtime, job);
  options.progress.complete(
    'validate-excerpt',
    `已确认 ${target.input.segmentIds.length} 个连续句子和 ${target.input.startMs}–${target.input.endMs} 毫秒音频范围`,
  );
  const outputBase = {
    materialId: target.input.materialId,
    revisionId: target.input.materialRevisionId,
    segmentIds: target.input.segmentIds,
    startMs: target.input.startMs,
    endMs: target.input.endMs,
  };
  const checkActive = () => runtime.jobs.assertActive(job.id, job.runId);

  options.progress.start(
    'clip-excerpt',
    '裁剪所选音频',
    `${target.input.startMs}–${target.input.endMs} 毫秒`,
  );
  const audioClip = await options.clipAudio(
    runtime.dir,
    target.media,
    target.input.startMs,
    target.input.endMs,
  );
  options.progress.complete(
    'clip-excerpt',
    `音频片段已准备，时长 ${((target.input.endMs - target.input.startMs) / 1000).toFixed(1)} 秒`,
  );
  const controller = new AbortController();
  const cancellation = setInterval(() => {
    try {
      checkActive();
    } catch {
      controller.abort(new Error('任务已停止'));
    }
  }, 250);
  cancellation.unref?.();

  try {
    checkActive();
    options.progress.start(
      'speech-transcription',
      '语音识别模型处理中',
      `正在等待 ${options.model} 返回候选文字；服务未提供可测量的实时进度`,
    );
    runtime.jobs.checkpoint(job.id, 'externalPending', true, job.runId);
    let result;
    try {
      result = await speech.transcribe({
        audio: await readFile(audioClip.path),
        filename: 'selected-audio.mp3',
        contentType: 'audio/mpeg',
        language: target.language,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof ProviderError && !['network', 'timeout'].includes(error.kind))
        runtime.jobs.checkpoint(job.id, 'externalPending', false, job.runId);
      throw error;
    }
    checkActive();
    if (!result.text.trim()) {
      runtime.jobs.checkpoint(job.id, 'externalPending', false, job.runId);
      throw new Error('语音识别服务没有返回候选文字');
    }
    options.progress.complete(
      'speech-transcription',
      `识别服务已返回 ${result.text.trim().length} 个字符`,
    );

    options.progress.start('save-candidate', '保存候选转写结果');
    const output: TranscribeExcerptTaskOutput = {
      ...outputBase,
      text: result.text.trim(),
      model: result.model,
    };
    runtime.jobs.checkpoint(job.id, 'transcribeExcerptOutput', output, job.runId);
    runtime.jobs.checkpoint(job.id, 'externalPending', false, job.runId);
    options.progress.complete(
      'save-candidate',
      '候选文字已保存到任务结果，可校对后再决定是否替换原文',
    );
    return output;
  } finally {
    clearInterval(cancellation);
    await unlink(audioClip.path).catch(() => {});
  }
}
