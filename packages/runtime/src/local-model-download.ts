import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { LocalSpeechModelId } from '@listening/contracts';
import { localSpeechModelSpec, type LocalSpeechModelSpec } from './local-speech-catalog.js';
import {
  localSpeechModelPath,
  localSpeechModelReady,
  markLocalSpeechModelReady,
  readLocalModelSource,
} from './local-speech-models.js';

export interface ModelDownloadProgress {
  completedBytes: number;
  totalBytes: number;
  file: string;
  phase: 'download' | 'verify';
}
export interface ModelDownloadOptions {
  signal: AbortSignal;
  onProgress?: (value: ModelDownloadProgress) => void;
  /** Test seam; production always uses the pinned catalog. */
  spec?: LocalSpeechModelSpec;
  fetch?: typeof fetch;
}
class ModelDownloadError extends Error {}

async function size(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 0;
    throw error;
  }
}
async function checksum(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  signal.throwIfAborted();
  return hash.digest('hex');
}

export async function downloadLocalSpeechModel(
  dir: string,
  modelId: LocalSpeechModelId,
  options: ModelDownloadOptions,
) {
  const spec = options.spec ?? localSpeechModelSpec(modelId);
  if (spec.id !== modelId) throw new Error('模型下载参数不一致');
  const signal = options.signal;
  signal.throwIfAborted();
  const totalBytes = spec.files.reduce((sum, file) => sum + file.size, 0);
  if (await localSpeechModelReady(dir, spec)) return { modelId, sizeBytes: totalBytes };
  const source = await readLocalModelSource(dir);
  const directory = localSpeechModelPath(dir, modelId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await rm(join(directory, '.ready.json'), { force: true });
  let completedBytes = 0;
  for (const file of spec.files) {
    signal.throwIfAborted();
    const destination = join(directory, file.name);
    const partial = destination + '.part';
    const report = (phase: ModelDownloadProgress['phase'], bytes: number) =>
      options.onProgress?.({
        completedBytes: completedBytes + bytes,
        totalBytes,
        file: file.name,
        phase,
      });
    if (
      (await size(destination)) === file.size &&
      (await checksum(destination, signal)) === file.sha256
    ) {
      completedBytes += file.size;
      report('verify', 0);
      continue;
    }
    await rm(destination, { force: true });
    let offset = await size(partial);
    if (offset > file.size) {
      await rm(partial, { force: true });
      offset = 0;
    }
    if (offset < file.size) {
      const controller = new AbortController();
      const combined = AbortSignal.any([signal, controller.signal]);
      let idle: ReturnType<typeof setTimeout>;
      const touch = () => {
        clearTimeout(idle);
        idle = setTimeout(
          () =>
            controller.abort(new Error('下载连接超时，请检查网络或在设置中更换模型下载源后重试。')),
          30_000,
        );
        idle.unref();
      };
      touch();
      let output: Awaited<ReturnType<typeof open>> | undefined;
      try {
        const response = await (options.fetch ?? fetch)(
          `${source}/${spec.repository}/resolve/${spec.revision}/${encodeURIComponent(file.name)}`,
          { headers: offset ? { Range: `bytes=${offset}-` } : {}, signal: combined },
        );
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          throw new ModelDownloadError(
            `模型下载失败（HTTP ${response.status}），请检查网络或更换下载源后重试。`,
          );
        }
        if (response.status === 206) {
          const expected = `bytes ${offset}-`;
          if (
            !response.headers.get('content-range')?.startsWith(expected) ||
            !response.headers.get('content-range')?.endsWith(`/${file.size}`)
          ) {
            await response.body.cancel();
            throw new ModelDownloadError('下载源的断点响应不正确，请更换下载源后重试。');
          }
        } else offset = 0;
        output = await open(partial, offset ? 'a' : 'w', 0o600);
        const reader = response.body.getReader();
        try {
          for (;;) {
            combined.throwIfAborted();
            const { value, done } = await reader.read();
            if (done) break;
            touch();
            if (offset + value.length > file.size)
              throw new ModelDownloadError('模型下载大小超过清单，请更换下载源后重试。');
            await output.writeFile(value);
            offset += value.length;
            report('download', offset);
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ModelDownloadError) throw error;
        throw new Error(
          controller.signal.aborted
            ? '模型下载超时，请检查网络或在设置中更换下载源，再点击下载继续。'
            : '模型下载未完成，请检查网络或更换下载源后重试；已下载的部分会保留。',
          { cause: error },
        );
      } finally {
        clearTimeout(idle!);
        await output?.close();
      }
    }
    report('verify', offset);
    if ((await size(partial)) !== file.size)
      throw new Error('模型下载提前中断，请点击下载继续，已下载的部分会保留。');
    if ((await checksum(partial, signal)) !== file.sha256) {
      await rm(partial, { force: true });
      throw new Error('模型 SHA256 校验失败，已移除损坏文件；请更换下载源后重新下载。');
    }
    await rename(partial, destination);
    completedBytes += file.size;
  }
  signal.throwIfAborted();
  await markLocalSpeechModelReady(dir, spec);
  return { modelId, sizeBytes: totalBytes };
}
