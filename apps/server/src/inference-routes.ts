import { randomUUID } from 'node:crypto';
import {
  ACCELERATED_SPEECH_FORMATS,
  INFERENCE_PROFILES,
  LOCAL_SPEECH_MODEL_IDS,
} from '@listening/contracts';
import { existsSync } from 'node:fs';
import { acceleratorCtcModel, englishCtcModelPath } from '@listening/materials';
import {
  hardwareRecommendation,
  inferenceRuntimeViews,
  localInferenceSettingsSchema,
  queueLocalRuntimeInstall,
  readLocalInferenceSettings,
  removeInferenceRuntime,
  queueLocalModelDownload,
  acceleratedSpeechViews,
  saveLocalInferenceSettings,
  supportedRuntimePlatform,
  type Runtime,
} from '@listening/runtime';
import { z } from 'zod';
import { HttpFailure } from './http-failure.js';
import type { RouteRegistrar } from './route-adapter.js';
import { isLocalRequest } from './server-access.js';
import { markRequestCommitted, requestSignal } from './request-scope.js';

const params = z.object({ profile: z.enum(INFERENCE_PROFILES) });
export function registerInferenceRoutes(route: RouteRegistrar, runtime: Runtime) {
  route(
    'GET',
    '/local-inference/hardware',
    (request) => {
      if (!isLocalRequest(request)) throw new HttpFailure(403, '请在运行听写间的电脑上查看硬件。');
      return hardwareRecommendation((request.query as { refresh?: string }).refresh === '1');
    },
    { processingTimeoutMs: 15000 },
  );
  route('GET', '/local-inference/runtimes', async (request) => ({
    ...readLocalInferenceSettings(runtime.dir),
    slots: await inferenceRuntimeViews(
      runtime,
      isLocalRequest(request),
      (request.query as { status?: string }).status !== '1',
    ),
    models: acceleratedSpeechViews(runtime),
    acceleratorCtcReady: existsSync(englishCtcModelPath(acceleratorCtcModel)),
  }));
  route('PUT', '/local-inference/settings', (request) => {
    if (!isLocalRequest(request))
      throw new HttpFailure(403, '请在运行听写间的电脑上更改运行环境。');
    const settings = saveLocalInferenceSettings(
      runtime.dir,
      localInferenceSettingsSchema.parse(request.body),
    );
    markRequestCommitted(request);
    return settings;
  });
  route('POST', '/local-inference/runtimes/:profile/install', (request) => {
    if (!isLocalRequest(request)) throw new HttpFailure(403, '请在运行听写间的电脑上安装组件。');
    const { profile } = params.parse(request.params);
    if (!supportedRuntimePlatform(profile))
      throw new HttpFailure(422, '此运行环境不支持当前系统。');
    const jobId = queueLocalRuntimeInstall(runtime, profile);
    markRequestCommitted(request);
    return { jobId };
  });
  route('POST', '/local-inference/models/:modelId/:format/install', (request) => {
    if (!isLocalRequest(request)) throw new HttpFailure(403, '请在运行听写间的电脑上安装组件。');
    const { modelId, format } = z
      .object({
        modelId: z.enum(LOCAL_SPEECH_MODEL_IDS),
        format: z.enum(ACCELERATED_SPEECH_FORMATS),
      })
      .parse(request.params);
    const jobId = queueLocalModelDownload(runtime, modelId, format);
    markRequestCommitted(request);
    return { jobId };
  });
  route('DELETE', '/local-inference/runtimes/:profile', async (request) => {
    if (!isLocalRequest(request)) throw new HttpFailure(403, '请在运行听写间的电脑上清理组件。');
    const { profile } = params.parse(request.params);
    const removed = await removeInferenceRuntime(
      runtime,
      profile,
      randomUUID(),
      requestSignal(request),
    );
    markRequestCommitted(request);
    return removed;
  });
}
