import { prepareSubtitleAcoustics } from './subtitle-acoustic-preparation.js';
import { prepareSubtitleOcrSource } from './subtitle-ocr-source.js';
import { runSubtitleOcrPipeline } from './subtitle-ocr-pipeline.js';
import type { AuthoringProgress } from './job-context.js';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AcousticAlignerPort, TextParserPort } from '@listening/materials';
import type { SubtitleOcrTaskOutput } from '@listening/contracts';
import {
  readImportAsset,
  attachVideo,
  downloadVideoPicture,
  type Job,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
export type { AuthoringProgress } from './job-context.js';
export async function fetchVideo(runtime: Runtime, job: Job, progress: AuthoringProgress) {
  const id = String(job.input.materialId);
  const material = runtime.app.getMaterialDetail(id).material;
  const controller = new AbortController(),
    timer = setInterval(() => {
      try {
        runtime.jobs.assertLease(job.id, job.runId);
      } catch (e) {
        controller.abort(e);
      }
    }, 200);
  timer.unref();
  try {
    const uploadAssetId = runtime.jobs.getCheckpoint(job.id, 'videoUploadAssetId');
    if (typeof uploadAssetId === 'string') {
      progress('verify', '校验上传的视频文件');
      const { asset, path } = await readImportAsset(runtime, uploadAssetId, job.id);
      if (asset.kind !== 'video') throw new Error('上传的视频文件引用无效');
      return await attachVideo(
        runtime,
        id,
        path,
        null,
        () => runtime.jobs.assertLease(job.id, job.runId),
        controller.signal,
        (update) => {
          const mode = update.mode === 'remux' ? '复用编码并整理视频封装' : '转码视频画面';
          progress(
            'prepare-video',
            mode,
            `${Math.floor(update.completedMs / 1000)} / ${Math.ceil(update.totalMs / 1000)} 秒`,
            Math.floor(update.completedMs / 1000),
            Math.ceil(update.totalMs / 1000),
            '秒',
          );
        },
        10 * 60_000,
      );
    }
    if (!material.sourceUrl) throw new Error('材料没有视频来源链接');
    progress('download', '下载低分辨率画面');
    const downloaded = await downloadVideoPicture(material.sourceUrl, runtime.dir, {
      signal: controller.signal,
    });
    const tmp = join(runtime.dir, 'tmp', randomUUID() + '.video');
    try {
      await writeFile(tmp, downloaded.bytes);
      progress('verify', '校验音视频时间轴');
      return await attachVideo(
        runtime,
        id,
        tmp,
        downloaded.sourceUrl,
        () => runtime.jobs.assertLease(job.id, job.runId),
        controller.signal,
      );
    } finally {
      await rm(tmp, { force: true });
    }
  } finally {
    clearInterval(timer);
  }
}
export async function subtitleOcr(
  runtime: Runtime,
  job: Job,
  engine: SubtitleOcrEngine,
  parser: TextParserPort,
  aligner: AcousticAlignerPort,
  progress: AuthoringProgress,
): Promise<SubtitleOcrTaskOutput & { needsReview: true }> {
  const source = prepareSubtitleOcrSource(runtime, job);
  const { input, material, start, end } = source;
  const controller = new AbortController(),
    timer = setInterval(() => {
      try {
        runtime.jobs.assertLease(job.id, job.runId);
      } catch (e) {
        controller.abort(e);
      }
    }, 200);
  timer.unref();
  const active = () => {
    controller.signal.throwIfAborted();
    runtime.jobs.assertLease(job.id, job.runId);
  };
  let acoustics: Awaited<ReturnType<typeof prepareSubtitleAcoustics>>;
  try {
    const previous = runtime.jobs.getCheckpoint(job.id, 'subtitleOutput') as
      (SubtitleOcrTaskOutput & { needsReview: true }) | undefined;
    if (
      previous &&
      runtime.store
        .read({ aggregate: 'revisions', ids: [previous.revisionId], metadataOnly: true })
        .materialRevisions.some((r) => r.id === previous.revisionId)
    )
      return previous;
    if (input.timing === 'align')
      acoustics = await prepareSubtitleAcoustics(
        runtime,
        { materialId: material.id, mediaId: material.mediaId!, start, end },
        engine,
        aligner,
        controller.signal,
      );
    return await runSubtitleOcrPipeline({
      runtime,
      job,
      source,
      engine,
      parser,
      aligner,
      acoustics,
      signal: controller.signal,
      abort: (reason) => controller.abort(reason),
      active,
      progress,
    });
  } finally {
    clearInterval(timer);
    await acoustics?.close();
    engine.close?.();
  }
}
