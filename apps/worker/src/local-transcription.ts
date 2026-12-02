import {
  runtimeRecordDecoders,
  resolveLocalSpeechModelDirectory,
  acceleratedSpeechModelAvailable,
  inferenceDiagnosticsSchema,
  withLocalInferenceSlot,
  withLocalResourceSlot,
  localTranscriptionInputSchema,
  type Job,
  type Runtime,
} from '@listening/runtime';
import type { AcousticAlignerPort } from '@listening/materials';
import type { LocalTranscriptionOutput } from '@listening/contracts';
import { DomainError } from '@listening/domain';
import { z } from 'zod';
import { jobAbortScope } from './job-abort-scope.js';
import { type LocalTranscriptionProgress } from './local-transcription-recognition.js';
import { transcribeWithLocalResources } from './local-transcription-resource.js';
export type { LocalTranscriptionProgress } from './local-transcription-recognition.js';

const outputSchema = z
  .object({
    materialId: z.string().min(1),
    revisionId: z.string().min(1),
    segmentCount: z.number().int().nonnegative(),
    model: z.string().min(1),
    needsReview: z.literal(true),
    inference: inferenceDiagnosticsSchema.optional(),
    alignmentInference: inferenceDiagnosticsSchema.optional(),
  })
  .strict();

export async function localTranscribe(
  runtime: Runtime,
  job: Job,
  progress: LocalTranscriptionProgress,
  acousticAligner: AcousticAlignerPort,
): Promise<LocalTranscriptionOutput> {
  const input = localTranscriptionInputSchema.parse(job.input);
  const cachedCheckpoint = runtime.jobs.getCheckpoint(job.id, 'localTranscriptionOutput');
  if (cachedCheckpoint !== undefined) {
    const cachedOutput = outputSchema.safeParse(cachedCheckpoint);
    if (!cachedOutput.success)
      throw new Error('本地语音转写结果检查点格式无效，不能安全恢复任务。');
    if (
      cachedOutput.data.materialId !== input.materialId ||
      cachedOutput.data.model !== `local:${input.modelId}`
    )
      throw new Error('本地语音转写输入与已保存结果不一致，请新建任务后重试。');
    return cachedOutput.data;
  }

  const state = runtime.store.read({ aggregate: 'material', id: input.materialId });
  const material = state.materials.find((entry) => entry.id === input.materialId);
  if (!material || material.archivedAt) throw new DomainError('not_found', '材料不存在或已删除');
  if (!material.mediaId) throw new DomainError('validation_error', '材料没有可用于识别的音频');
  const media = runtime.store.get('media', material.mediaId, runtimeRecordDecoders.media);
  if (!media) throw new DomainError('not_found', '材料音频文件不存在');
  if (input.endMs > media.durationMs)
    throw new DomainError('validation_error', '转写范围超出音频时长');
  const sourceRevisionId = input.baseRevisionId ?? material.currentRevisionId ?? undefined;
  const sourceRevision = sourceRevisionId
    ? state.materialRevisions.find(
        (revision) => revision.id === sourceRevisionId && revision.materialId === material.id,
      )
    : undefined;
  if (sourceRevisionId && !sourceRevision)
    throw new DomainError('validation_error', '原文版本不存在或不属于此材料');

  const abortScope = jobAbortScope(runtime, job);
  let wasQueuedForCpu = false;
  let wasQueuedForModel = false;
  try {
    return await withLocalResourceSlot(
      runtime,
      `model:${input.modelId}`,
      { id: job.id, runId: job.runId },
      abortScope.signal,
      async (modelSignal) => {
        const modelDirectory = await resolveLocalSpeechModelDirectory(
          runtime.dir,
          input.modelId,
        ).catch((error) => {
          if (acceleratedSpeechModelAvailable(input.modelId)) return undefined;
          throw error;
        });
        return withLocalInferenceSlot(
          runtime,
          { id: job.id, runId: job.runId },
          modelSignal,
          async (slotSignal) => {
            const active = () => {
              slotSignal.throwIfAborted();
              runtime.jobs.assertActive(job.id, job.runId);
            };
            active();
            if (wasQueuedForCpu || wasQueuedForModel) {
              progress('local-inference-slot', '本地推理', '已获得本地推理资源，开始处理。', 1, 1);
            }
            return await transcribeWithLocalResources({
              runtime,
              job,
              input,
              source: { material, revision: sourceRevision, originalSegments: state.segments },
              media,
              acousticAligner,
              modelDirectory,
              signal: slotSignal,
              active,
              progress,
            });
          },
          () => {
            wasQueuedForCpu = true;
            progress('local-inference-slot', '排队中', '等待其他 OCR 或本地语音任务处理完成。');
          },
        );
      },
      () => {
        wasQueuedForModel = true;
        progress('local-model-slot', '排队中', '等待该语音模型的下载或删除操作完成。');
      },
    );
  } finally {
    abortScope.close();
  }
}
