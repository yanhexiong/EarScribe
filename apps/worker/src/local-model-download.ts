import {
  downloadLocalSpeechModel,
  createDownloadFetch,
  readNetworkProxySettings,
  localSpeechModelPath,
  managedComponentPath,
  withLocalResourceSlot,
  acceleratedSpeechModelFolder,
  acceleratedSpeechModelSpec,
  acceleratedSpeechModelStamp,
  installedAcceleratedSpeechModel,
  readLocalModelSource,
  DEFAULT_MODEL_SOURCE,
  type Job,
  type Runtime,
} from '@listening/runtime';
import { localModelDownloadInputSchema } from '@listening/runtime';
import { jobAbortScope } from './job-abort-scope.js';
import type { TaskProgressStepUnit } from '@listening/contracts';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadFfmpegAsset } from './ffmpeg-download.js';

export async function downloadLocalModel(
  runtime: Runtime,
  job: Job,
  progress: (
    key: string,
    label: string,
    detail?: string,
    done?: number,
    total?: number,
    unitLabel?: string,
    unit?: TaskProgressStepUnit,
  ) => void,
) {
  const { modelId, format } = localModelDownloadInputSchema.parse(job.input);
  const scope = jobAbortScope(runtime, job);
  const network = createDownloadFetch(readNetworkProxySettings(runtime.dir));
  let lastReported = -Infinity;
  try {
    return await withLocalResourceSlot(
      runtime,
      'model:' + modelId,
      job,
      scope.signal,
      async (signal) => {
        if (format) {
          const spec = acceleratedSpeechModelSpec(modelId, format);
          const total = spec.files.reduce((bytes, file) => bytes + file[1], 0);
          if (installedAcceleratedSpeechModel(modelId, format))
            return { modelId, format, sizeBytes: total };
          const folder = await managedComponentPath(
            runtime.dir,
            acceleratedSpeechModelFolder(modelId, format),
          );
          await mkdir(folder, { recursive: true, mode: 0o700 });
          const configured = await readLocalModelSource(runtime.dir);
          const sources =
            configured === DEFAULT_MODEL_SOURCE
              ? ['https://hf-mirror.com', configured]
              : [configured];
          let completed = 0;
          for (const [name, bytes, sha256] of spec.files) {
            const part = await managedComponentPath(runtime.dir, join(folder, name + '.part'));
            const asset = spec.repo + '/resolve/' + spec.revision + '/' + name;
            for (const [index, source] of sources.entries()) {
              try {
                await downloadFfmpegAsset({
                  url: new URL(source + '/' + asset),
                  part,
                  bytes,
                  maxBytes: bytes,
                  sha256,
                  source: new URL(source).hostname,
                  request: network.fetch,
                  signal,
                  progress: (_key, _label, patch) =>
                    progress(
                      'download',
                      '下载本地语音模型',
                      name + ' · ' + (patch?.detail ?? ''),
                      completed + (patch?.completedUnits ?? 0),
                      total,
                      undefined,
                      'bytes',
                    ),
                });
                break;
              } catch (error) {
                signal.throwIfAborted();
                if (index + 1 === sources.length) throw error;
              }
            }
            await rename(part, join(folder, name));
            completed += bytes;
          }
          await writeFile(join(folder, '.ready.tmp'), acceleratedSpeechModelStamp(spec), {
            mode: 0o600,
          });
          await rename(join(folder, '.ready.tmp'), join(folder, '.ready.json'));
          return { modelId, format, sizeBytes: total };
        }
        await managedComponentPath(runtime.dir, localSpeechModelPath(runtime.dir, modelId));
        return downloadLocalSpeechModel(runtime.dir, modelId, {
          signal,
          fetch: network.fetch,
          onProgress: (value) => {
            const now = performance.now();
            if (
              value.phase !== 'verify' &&
              value.completedBytes !== value.totalBytes &&
              now - lastReported < 250
            )
              return;
            lastReported = now;
            runtime.jobs.assertActive(job.id, job.runId);
            progress(
              value.phase,
              value.phase === 'verify' ? '校验模型 SHA256' : '下载本地语音模型',
              `${modelId} · ${value.file}`,
              value.completedBytes,
              value.totalBytes,
              undefined,
              'bytes',
            );
          },
        });
      },
      () => progress('model-queue', '排队中', '等待相同模型的下载或删除操作完成'),
    );
  } finally {
    scope.close();
    await network.close();
  }
}
