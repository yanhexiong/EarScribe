import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DomainError } from '@listening/domain';
import { LOCAL_SPEECH_MODEL_IDS, type LocalSpeechSettings } from '@listening/contracts';
import {
  localSpeechModelViews,
  readComponentSettings,
  saveLocalModelSource,
  installedLocalSpeechModelPath,
  resolveLocalSpeechModelDirectory,
  localInferenceBusy,
  withLocalResourceSlot,
  withLocalInferenceSlot,
  activeLocalModelDownloads,
  acceleratedSpeechModelAvailable,
  queueLocalRuntimeInstall,
  queueLocalModelDownload,
  localTranscriptionInputSchema,
  componentRequired,
  mediaTool,
  managedComponentPath,
  revisionMetadata,
  runtimeRecordDecoders,
  saveLocalPythonIndex,
  type Runtime,
} from '@listening/runtime';
import { localSpeechConfiguration } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { markRequestCommitted, requestSignal } from './request-scope.js';
import { HttpFailure } from './http-failure.js';

export async function localSpeechSettings(
  runtime: Runtime,
  signal?: AbortSignal,
): Promise<LocalSpeechSettings> {
  const [models, configuration] = await Promise.all([
    localSpeechModelViews(runtime.dir),
    localSpeechConfiguration(signal),
  ]);
  for (const model of models) if (acceleratedSpeechModelAvailable(model.id)) model.state = 'ready';
  for (const task of activeLocalModelDownloads(runtime)) {
    if (task.format) continue;
    const model = models.find((model) => model.id === task.modelId);
    if (model) {
      model.state = 'downloading';
      model.downloadJobId = task.id;
    }
  }
  return { models, ...readComponentSettings(runtime.dir), runtime: configuration };
}

export function registerLocalSpeechRoutes(route: RouteRegistrar, runtime: Runtime) {
  route('GET', '/local-speech', (request) => localSpeechSettings(runtime, requestSignal(request)), {
    processingTimeoutMs: 5000,
  });
  route('PATCH', '/local-speech', async (request) => {
    const { downloadSource } = z
      .object({ downloadSource: z.string().max(2048) })
      .strict()
      .parse(request.body);
    await saveLocalModelSource(runtime.dir, downloadSource);
    markRequestCommitted(request);
    return localSpeechSettings(runtime);
  });
  route('PUT', '/local-speech/python-index', async (request) => {
    const { pythonIndex } = z
      .object({ pythonIndex: z.string().max(2048).nullable() })
      .strict()
      .parse(request.body);
    await saveLocalPythonIndex(runtime.dir, pythonIndex);
    markRequestCommitted(request);
    return localSpeechSettings(runtime);
  });
  route('POST', '/local-runtime/install', (request) => {
    const jobId = queueLocalRuntimeInstall(runtime);
    markRequestCommitted(request);
    return { jobId };
  });
  route('POST', '/local-speech/models/:modelId/download', (request) => {
    const { modelId } = z.object({ modelId: z.enum(LOCAL_SPEECH_MODEL_IDS) }).parse(request.params);
    const jobId = queueLocalModelDownload(runtime, modelId);
    markRequestCommitted(request);
    return { jobId };
  });
  route('DELETE', '/local-speech/models/:modelId', async (request) => {
    const { modelId } = z.object({ modelId: z.enum(LOCAL_SPEECH_MODEL_IDS) }).parse(request.params);
    if (
      localInferenceBusy(runtime) ||
      localInferenceBusy(runtime, 'model:' + modelId) ||
      activeLocalModelDownloads(runtime).some((job) => job.modelId === modelId)
    )
      throw new DomainError('conflict', '模型正在使用或下载，请先取消任务，等待结束后再删除。');
    const conflict = () => {
      throw new DomainError('conflict', '模型正在使用或下载，请结束任务后再删除。');
    };
    const owner = randomUUID();
    return withLocalInferenceSlot(
      runtime,
      owner,
      requestSignal(request),
      (signal) =>
        withLocalResourceSlot(
          runtime,
          'model:' + modelId,
          owner,
          signal,
          async () => {
            const directory = await managedComponentPath(
              runtime.dir,
              installedLocalSpeechModelPath(runtime.dir, modelId),
            );
            await rm(directory, { recursive: true, force: true });
            markRequestCommitted(request);
            return localSpeechSettings(runtime);
          },
          conflict,
        ),
      conflict,
    );
  });
  route(
    'POST',
    '/materials/:id/local-transcription',
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const raw = z.record(z.string(), z.unknown()).parse(request.body);
      const input = localTranscriptionInputSchema.parse({ ...raw, materialId: id });
      const configuration = await localSpeechConfiguration(requestSignal(request));
      if (!configuration.configured && runtime.desktop)
        componentRequired('local-runtime', '本地语音与字幕推理环境', '安装');
      if (!configuration.configured)
        throw new HttpFailure(422, configuration.reason ?? '请先安装本地语音环境。');
      if (runtime.desktop) mediaTool('ffmpeg', runtime.dir);
      try {
        await resolveLocalSpeechModelDirectory(runtime.dir, input.modelId);
      } catch (error) {
        if (!acceleratedSpeechModelAvailable(input.modelId)) {
          if (runtime.desktop && error instanceof DomainError)
            componentRequired(input.modelId, '所选 Whisper 本地语音模型');
          throw error;
        }
      }
      const material = runtime.app.getMaterialDetail(id).material;
      if (!material.mediaId)
        throw new DomainError('validation_error', '材料没有音频，请先添加音频。');
      const media = runtime.store.get('media', material.mediaId, runtimeRecordDecoders.media);
      if (!media || input.endMs > media.durationMs)
        throw new DomainError('validation_error', '转写范围超出音频时长。');
      if (
        input.baseRevisionId &&
        revisionMetadata(runtime, input.baseRevisionId)?.materialId !== id
      )
        throw new DomainError('validation_error', '原稿版本不属于当前材料，请刷新后重试。');
      const job = runtime.jobs.enqueue('local_transcribe', input);
      markRequestCommitted(request);
      return { jobId: job.id };
    },
    { processingTimeoutMs: 5000 },
  );
}
