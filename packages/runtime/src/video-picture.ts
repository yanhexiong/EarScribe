import { runtimeRecordDecoders } from './record-codecs/index.js';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, mkdtemp, writeFile, readFile, rm, rename, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { existsSync, rmSync } from 'node:fs';
import { mediaTool } from './media-tools.js';
import type { VideoSourceView, SubtitleRegion } from '@listening/contracts';
import { DomainError } from '@listening/domain';
import type { Runtime } from './runtime.js';
import { runTool } from './media.js';
import { selectVideoSourceParser } from './video-source-parsers.js';
import { browserVideoOutput } from './video-format.js';
export interface StoredVideo {
  materialId: string;
  filename: string;
  width: number;
  height: number;
  frameRate?: number;
  durationMs: number;
  sourceUrl: string | null;
}
export function videoDirectory(runtime: Runtime, id: string) {
  return join(runtime.dir, 'media', 'video-cache', createHash('sha256').update(id).digest('hex'));
}
export function videoSourceView(runtime: Runtime, id: string): VideoSourceView {
  const { material } = runtime.app.getMaterialDetail(id);
  if (material.archivedAt) throw new DomainError('not_found', '材料已删除', { entityId: id });
  const cached = runtime.store.get('videoSources', id, runtimeRecordDecoders.videoSources);
  const view = {
    materialId: id,
    reason: null,
    width: null,
    height: null,
    durationMs: material.durationMs,
    sourceUrl: material.sourceUrl,
    fetchJobId: null,
  } as VideoSourceView;
  const videoJobs = runtime.jobs
    .list()
    .filter((j) => j.type === 'video_fetch' && j.input.materialId === id);
  const job = videoJobs.find((j) => ['running', 'queued'].includes(j.status));
  if (job) return { ...view, status: 'downloading', fetchJobId: job.id };
  if (cached && existsSync(join(videoDirectory(runtime, id), cached.filename)))
    return { ...view, ...cached, status: 'ready' };
  if (
    material.sourceUrl &&
    ['youtube', 'bilibili'].includes(selectVideoSourceParser(material.sourceUrl).id)
  )
    return {
      ...view,
      status: 'downloadable',
      reason: '尚未缓存画面，可下载同一视频的低分辨率画面。',
    };
  if (!material.sourceUrl && videoJobs.length)
    return {
      ...view,
      status: 'upload_required',
      reason: '上次视频处理未完成，可重试任务或重新上传视频。',
    };
  const evidence = runtime.store.get('sourceEvidence', id, runtimeRecordDecoders.sourceEvidence);
  return {
    ...view,
    status: evidence?.mediaKind === 'video' ? 'upload_required' : 'unsupported',
    reason:
      evidence?.mediaKind === 'video'
        ? '此材料尚未保留画面，请上传同一原视频。'
        : '此材料没有可用的视频来源。',
  };
}
export async function prepareVideo(
  runtime: Runtime,
  inputPath: string,
  durationMs: number,
  sourceUrl: string | null,
  signal?: AbortSignal,
  onProgress?: (progress: VideoPreparationProgress) => void,
  timeoutMs = 55000,
) {
  const info = JSON.parse(
    await runTool(
      mediaTool('ffprobe', runtime.dir),
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', inputPath],
      30000,
      signal,
    ),
  );
  const stream = info.streams?.find((s: { codec_type: string }) => s.codec_type === 'video');
  const duration = Math.round(Number(stream?.duration ?? info.format?.duration) * 1000);
  const [rateNumerator, rateDenominator] = String(stream?.avg_frame_rate ?? '25/1')
    .split('/')
    .map(Number);
  const frameRate = rateNumerator! / rateDenominator!;
  if (!stream || !Number.isFinite(duration) || !stream.width || !stream.height)
    throw new DomainError('validation_error', '文件没有可读取的视频画面');
  if (Math.abs(duration - durationMs) > 1000)
    throw new DomainError(
      'validation_error',
      `视频与音频时长不一致（${duration} ms / ${durationMs} ms），请使用同一来源视频。`,
    );
  const bytes = (await stat(inputPath)).size;
  if (bytes > 256 * 1024 * 1024) throw new DomainError('validation_error', '视频超过 256 MB 上限');
  const output = browserVideoOutput(stream.codec_name, stream.pix_fmt);
  const filename = randomUUID() + (output?.extension ?? '.mp4');
  const prepared = join(runtime.dir, 'tmp', filename);
  const mode = output ? 'remux' : 'transcode';
  onProgress?.({ mode, completedMs: 0, totalMs: duration });
  try {
    const outputArgs = output
      ? [
          '-c:v',
          'copy',
          '-f',
          output.muxer,
          ...(output.muxer === 'mp4' ? ['-movflags', '+faststart'] : []),
        ]
      : [
          '-vf',
          "scale=-2:'min(720,ih)'",
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '24',
          '-movflags',
          '+faststart',
        ];
    const arguments_ = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-y',
      '-i',
      inputPath,
      '-map',
      '0:v:0',
      '-an',
      ...outputArgs,
      '-progress',
      'pipe:1',
      '-nostats',
      prepared,
    ];
    let outputBuffer = '';
    const reportProgress = (chunk: string) => {
      outputBuffer += chunk;
      const lines = outputBuffer.split(/\r?\n/);
      outputBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const match = /^out_time_ms=(\d+)$/.exec(line);
        if (!match) continue;
        const completedMs = Math.min(duration, Math.max(0, Number(match[1]) / 1000));
        onProgress?.({ mode, completedMs, totalMs: duration });
      }
    };
    await runTool(mediaTool('ffmpeg', runtime.dir), arguments_, timeoutMs, signal, reportProgress);
    signal?.throwIfAborted();
    onProgress?.({ mode, completedMs: duration, totalMs: duration });
    return {
      path: prepared,
      filename,
      width: output
        ? stream.width
        : Math.round((stream.width * Math.min(1, 720 / stream.height)) / 2) * 2,
      height: output ? stream.height : Math.min(720, stream.height),
      durationMs: duration,
      frameRate: Number.isFinite(frameRate) && frameRate > 0 ? frameRate : 25,
      sourceUrl,
    };
  } catch (error) {
    await rm(prepared, { force: true });
    throw error;
  }
}

export interface VideoPreparationProgress {
  mode: 'remux' | 'transcode';
  completedMs: number;
  totalMs: number;
}
export async function attachVideo(
  runtime: Runtime,
  id: string,
  inputPath: string,
  sourceUrl: string | null,
  beforeCommit = () => {},
  signal?: AbortSignal,
  onProgress?: (progress: VideoPreparationProgress) => void,
  timeoutMs = 55000,
) {
  const material = runtime.app.getMaterialDetail(id).material;
  if (!material.mediaId || !material.durationMs)
    throw new DomainError('validation_error', '先为材料添加对应音频');
  const prepared = await prepareVideo(
    runtime,
    inputPath,
    material.durationMs,
    sourceUrl,
    signal,
    onProgress,
    timeoutMs,
  );
  try {
    signal?.throwIfAborted();
    await commitVideo(runtime, id, prepared, beforeCommit, signal);
    return videoSourceView(runtime, id);
  } finally {
    await rm(prepared.path, { force: true });
  }
}
export async function commitVideo(
  runtime: Runtime,
  id: string,
  prepared: Awaited<ReturnType<typeof prepareVideo>>,
  beforeCommit = () => {},
  signal?: AbortSignal,
) {
  const dir = videoDirectory(runtime, id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, prepared.filename);
  try {
    await pipeline(
      createReadStream(prepared.path, { signal }),
      createWriteStream(target, { mode: 0o600 }),
      { signal },
    );
    signal?.throwIfAborted();
    runtime.store.transaction(() => {
      signal?.throwIfAborted();
      beforeCommit();
      const material = runtime.app.getMaterialDetail(id).material;
      if (material.archivedAt) throw new Error('材料已删除');
      const { path, ...data } = prepared;
      runtime.store.put('videoSources', id, { ...data, materialId: id });
    });
  } catch (e) {
    await rm(target, { force: true });
    throw e;
  }
}
export function removeVideo(runtime: Runtime, id: string) {
  runtime.store.remove('videoSources', id);
  rmSync(videoDirectory(runtime, id), { recursive: true, force: true });
}
interface SharedFrameWork {
  controller: AbortController;
  consumers: number;
  settled: boolean;
  promise: Promise<Buffer>;
}

const pendingFrames = new Map<string, SharedFrameWork>();

async function consumeSharedFrame(
  key: string,
  signal: AbortSignal | undefined,
  start: (signal: AbortSignal) => Promise<Buffer>,
): Promise<Buffer> {
  signal?.throwIfAborted();
  let work = pendingFrames.get(key);
  if (!work) {
    const controller = new AbortController();
    const created: SharedFrameWork = {
      controller,
      consumers: 0,
      settled: false,
      promise: Promise.resolve(Buffer.alloc(0)),
    };
    created.promise = start(controller.signal).finally(() => {
      created.settled = true;
      if (pendingFrames.get(key) === created) pendingFrames.delete(key);
    });
    pendingFrames.set(key, created);
    work = created;
  }

  work.consumers += 1;
  let onAbort: (() => void) | undefined;
  try {
    if (!signal) return await work.promise;
    const aborted = new Promise<Buffer>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException('已取消', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([work.promise, aborted]);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    work.consumers -= 1;
    if (work.consumers === 0 && !work.settled) {
      if (pendingFrames.get(key) === work) pendingFrames.delete(key);
      work.controller.abort(signal?.reason);
      await work.promise.catch(() => undefined);
    }
  }
}

/** Decode one short interval for a task batch, rather than seeking in a new process per frame. */
export async function videoFrameBatch(
  runtime: Runtime,
  id: string,
  timestampsMs: readonly number[],
  width: number,
  region: SubtitleRegion,
  signal?: AbortSignal,
  decodeThreads = 2,
): Promise<Buffer[]> {
  signal?.throwIfAborted();
  if (videoSourceView(runtime, id).status !== 'ready')
    throw new DomainError('not_found', '视频画面尚未准备好', { entityId: id });
  const video = runtime.store.get('videoSources', id, runtimeRecordDecoders.videoSources)!;
  if (
    !timestampsMs.length ||
    timestampsMs.length > 32 ||
    timestampsMs.some((atMs) => !Number.isFinite(atMs) || atMs < 0 || atMs >= video.durationMs) ||
    !Number.isSafeInteger(decodeThreads) ||
    decodeThreads < 1 ||
    decodeThreads > 2
  )
    throw new DomainError('validation_error', '取帧时间超出视频范围或批量上限');
  const times = timestampsMs.map((atMs) =>
    Math.min(atMs, Math.max(0, video.durationMs - 1000 / (video.frameRate ?? 25) - 1)),
  );
  const start = Math.min(...times);
  const crop = `crop=iw*${region.right - region.left}:ih*${region.bottom - region.top}:iw*${region.left}:ih*${region.top}`;
  const outputs = times.map((_, index) => `[frame${index}]`).join('');
  const filters = [
    `[0:v:0]${crop},scale='min(${width},iw)':-2,split=${times.length}${outputs}`,
    ...times.map(
      (atMs, index) =>
        `[frame${index}]trim=start=${(atMs - start) / 1000},setpts=PTS-STARTPTS[out${index}]`,
    ),
  ].join(';');
  const scratch = await mkdtemp(join(runtime.dir, 'tmp', 'subtitle-frames-'));
  const files = times.map((_, index) => join(scratch, `${index}.jpg`));
  try {
    await runTool(
      mediaTool('ffmpeg', runtime.dir),
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-y',
        '-threads',
        String(decodeThreads),
        '-ss',
        String(start / 1000),
        '-i',
        join(videoDirectory(runtime, id), video.filename),
        '-filter_complex_threads',
        '1',
        '-filter_complex',
        filters,
        ...files.flatMap((file, index) => [
          '-map',
          `[out${index}]`,
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-q:v',
          '3',
          file,
        ]),
      ],
      30000,
      signal,
    );
    signal?.throwIfAborted();
    return await Promise.all(files.map((file) => readFile(file)));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function videoFrame(
  runtime: Runtime,
  id: string,
  atMs: number,
  width: number,
  region?: SubtitleRegion,
  signal?: AbortSignal,
  cache = true,
): Promise<Buffer> {
  signal?.throwIfAborted();
  const view = videoSourceView(runtime, id);
  if (view.status !== 'ready')
    throw new DomainError('not_found', '视频画面尚未准备好', { entityId: id });
  const video = runtime.store.get('videoSources', id, runtimeRecordDecoders.videoSources)!;
  if (atMs < 0 || atMs >= video.durationMs)
    throw new DomainError('validation_error', '取帧时间超出视频范围');
  const key = createHash('sha256')
    .update(JSON.stringify([video.filename, atMs, width, region]))
    .digest('hex');
  const dir = videoDirectory(runtime, id),
    file = join(dir, key + '.jpg');
  const workKey = file + (cache ? ':cache' : ':transient');
  if (existsSync(file)) {
    const bytes = await readFile(file, { signal });
    signal?.throwIfAborted();
    return bytes;
  }
  return consumeSharedFrame(workKey, signal, async (sharedSignal) => {
    const tmp = join(dir, key + '-' + randomUUID() + '.jpg');
    const cacheTemporary = join(dir, key + '-' + randomUUID() + '.cache.tmp');
    try {
      const crop = region
        ? `crop=iw*${region.right - region.left}:ih*${region.bottom - region.top}:iw*${region.left}:ih*${region.top},`
        : '';
      await runTool(
        mediaTool('ffmpeg', runtime.dir),
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-y',
          '-ss',
          String(
            Math.min(atMs, Math.max(0, video.durationMs - 1000 / (video.frameRate ?? 25) - 1)) /
              1000,
          ),
          '-i',
          join(dir, video.filename),
          '-frames:v',
          '1',
          '-vf',
          crop + `scale='min(${width},iw)':-2`,
          '-q:v',
          '3',
          tmp,
        ],
        30000,
        sharedSignal,
      );
      sharedSignal.throwIfAborted();
      const bytes = await readFile(tmp, { signal: sharedSignal });
      if (cache) {
        sharedSignal.throwIfAborted();
        await writeFile(cacheTemporary, bytes, { mode: 0o600, signal: sharedSignal });
        sharedSignal.throwIfAborted();
        await rename(cacheTemporary, file);
      }
      return bytes;
    } finally {
      await Promise.all([rm(tmp, { force: true }), rm(cacheTemporary, { force: true })]);
    }
  });
}

export function materialRevision(runtime: Runtime, materialId: string, revisionId: string) {
  const detail = runtime.app.getMaterialDetail(materialId),
    state = runtime.store.read({ aggregate: 'revision', id: revisionId });
  const revision = state.materialRevisions.find(
    (r) => r.id === revisionId && r.materialId === materialId,
  );
  if (!revision)
    throw new DomainError('not_found', '文稿修订不存在或不属于此材料', { entityId: revisionId });
  return {
    ...detail,
    revision,
    segments: state.segments
      .filter((s) => s.revisionId === revisionId)
      .sort((a, b) => a.ordinal - b.ordinal),
  };
}
