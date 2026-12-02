import { z } from 'zod';
import {
  ACCELERATED_SPEECH_FORMATS,
  INFERENCE_PROFILES,
  LOCAL_SPEECH_MODEL_IDS,
  type AcceleratedSpeechFormat,
  type InferenceProfile,
  type LocalSpeechModelId,
} from '@listening/contracts';
import type { Runtime } from './runtime.js';

const rowSchema = z.object({
  id: z.string(),
  modelId: z.enum(LOCAL_SPEECH_MODEL_IDS),
  format: z.enum(ACCELERATED_SPEECH_FORMATS).nullable(),
});
/** Model-manager polling reads two narrow columns, never task checkpoints/history. */
export function activeLocalModelDownloads(runtime: Pick<Runtime, 'store'>) {
  return runtime.store.db
    .prepare(
      `SELECT id,json_extract(json,'$.input.modelId') AS modelId,json_extract(json,'$.input.format') AS format
    FROM records WHERE collection='jobs' AND status IN ('queued','running')
      AND json_extract(json,'$.type')='local_model_download' ORDER BY created_at,id`,
    )
    .all()
    .map((row) => {
      const parsed = rowSchema.safeParse(row);
      if (!parsed.success) throw new Error('本地模型下载任务记录无效，请检查任务数据。');
      return parsed.data;
    });
}

export function activeLocalRuntimeInstall(
  runtime: Pick<Runtime, 'store'>,
  profile: InferenceProfile = 'cpu',
): string | null {
  const row = runtime.store.db
    .prepare(
      `SELECT id FROM records WHERE collection='jobs' AND status IN ('queued','running')
        AND json_extract(json,'$.type')='local_runtime_install'
        AND COALESCE(json_extract(json,'$.input.profile'),'cpu')=? ORDER BY created_at,id LIMIT 1`,
    )
    .get(profile);
  if (row === undefined) return null;
  const parsed = z.object({ id: z.string().min(1) }).safeParse(row);
  if (!parsed.success) throw new Error('本地运行环境安装任务记录无效，请检查任务数据。');
  return parsed.data.id;
}

export const localRuntimeInstallSchema = z
  .object({ profile: z.enum(INFERENCE_PROFILES).default('cpu') })
  .strict();

export function queueLocalRuntimeInstall(runtime: Runtime, profile: InferenceProfile = 'cpu') {
  return runtime.store.transaction(
    () =>
      activeLocalRuntimeInstall(runtime, profile) ??
      runtime.jobs.enqueue('local_runtime_install', { profile }).id,
  );
}

export function queueLocalModelDownload(
  runtime: Runtime,
  modelId: LocalSpeechModelId,
  format?: AcceleratedSpeechFormat,
) {
  return runtime.store.transaction(
    () =>
      activeLocalModelDownloads(runtime).find(
        (job) => job.modelId === modelId && job.format === (format ?? null),
      )?.id ??
      runtime.jobs.enqueue('local_model_download', { modelId, ...(format ? { format } : {}) }).id,
  );
}
