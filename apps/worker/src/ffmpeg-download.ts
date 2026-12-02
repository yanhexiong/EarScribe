import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { extensionsDirectory, restrictFilePermissions } from '@listening/platform';
import { managedComponentPath, mediaToolFile, MEDIA_TOOLS, runTool } from '@listening/runtime';
import JSZip from 'jszip';
import type { JobContext } from './job-context.js';

const official = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';
const mirror = 'https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1';
const limit = 256 * 1024 ** 2;
export const ffmpegMirrorAssets = [
  {
    name: 'ffmpeg-win32-x64.gz',
    output: 'ffmpeg.exe',
    bytes: 29581307,
    sha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
  },
  {
    name: 'ffprobe-win32-x64.gz',
    output: 'ffprobe.exe',
    bytes: 29521644,
    sha256: 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d',
  },
  {
    name: 'win32-x64.LICENSE.gz',
    output: 'LICENSE',
    bytes: 12148,
    sha256: 'd751d40ef8ba97bf46964ae203bf88e7c0027b5459946ac758403c1bb032523f',
  },
] as const;

class InvalidDownload extends Error {}
interface DownloadOptions {
  url: URL;
  part: string;
  maxBytes: number;
  bytes?: number;
  sha256?: string;
  source: string;
  request: typeof fetch;
  signal: AbortSignal;
  progress: JobContext['progress'];
  assetLabel?: string;
}

// A .part remains usable after an interrupted body, provided the next response
// names the exact requested offset. A server that ignores Range restarts it.
export async function downloadComponentAsset(options: DownloadOptions): Promise<void> {
  const {
    url,
    part,
    maxBytes,
    bytes,
    sha256,
    source,
    request,
    signal,
    progress,
    assetLabel = 'FFmpeg',
  } = options;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  let offset = await stat(part).then(
    (file) => file.size,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 0;
      throw error;
    },
  );
  try {
    if (offset > maxBytes || (bytes && offset > bytes))
      throw new InvalidDownload('Invalid partial file size.');
    if (!(bytes && offset === bytes)) {
      let completed = false;
      for (let attempt = 0; attempt < 3 && !completed; attempt++) {
        timeout.throwIfAborted();
        try {
          const started = performance.now();
          let updated = started;
          let received = 0;
          const response = await request(url, {
            signal: timeout,
            headers: {
              'accept-encoding': 'identity',
              ...(offset ? { range: `bytes=${offset}-` } : {}),
            },
          });
          const length = Number(response.headers.get('content-length'));
          const contentRange = response.headers.get('content-range') ?? '';
          if (response.status === 416 && offset && contentRange === `bytes */${offset}` && sha256) {
            await response.body?.cancel();
            completed = true;
            break;
          }
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(contentRange)?.slice(1).map(Number);
          const validRange =
            range &&
            range.every(Number.isSafeInteger) &&
            range[0] === offset &&
            range[1] >= offset &&
            range[1] < range[2] &&
            (!length || length === range[1] - offset + 1);
          const total = response.status === 206 && validRange ? range[2] : length || bytes;
          if (
            (response.status === 206 && !validRange) ||
            (total && (total > maxBytes || (bytes && total !== bytes)))
          ) {
            await response.body?.cancel();
            throw new InvalidDownload(`Invalid ${assetLabel} download size or Content-Range.`);
          }
          if (
            ![200, 206].includes(response.status) ||
            !response.body ||
            ![null, 'identity'].includes(response.headers.get('content-encoding'))
          ) {
            await response.body?.cancel();
            throw new Error(`${assetLabel} download failed (HTTP ${response.status}).`);
          }
          if (response.status === 200) offset = 0;
          const start = offset;
          const report = () => {
            const speed = received / Math.max(0.001, (performance.now() - started) / 1000);
            const speedText =
              speed >= 1e6
                ? (speed / 1e6).toFixed(2) + ' MB/s'
                : (speed / 1e3).toFixed(1) + ' KB/s';
            progress('component-download', '下载组件', {
              detail: `${source} · ${speedText}`,
              completedUnits: offset,
              ...(total ? { totalUnits: total } : {}),
              unit: 'bytes',
            });
          };
          report();
          await pipeline(
            Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
            new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                received += chunk.length;
                const end = start + received;
                if (
                  end > maxBytes ||
                  (total && end > total) ||
                  (response.status === 206 && range && end > range[1] + 1)
                ) {
                  return callback(
                    new InvalidDownload(`${assetLabel} download exceeds the declared size.`),
                  );
                }
                if (performance.now() - updated >= 250) {
                  offset = end;
                  updated = performance.now();
                  try {
                    report();
                  } catch (error) {
                    return callback(error as Error);
                  }
                }
                callback(null, chunk);
              },
            }),
            createWriteStream(part, { flags: start ? 'a' : 'w', mode: 0o600 }),
            { signal: timeout },
          );
          offset = start + received;
          report();
          if (
            !received ||
            (response.status === 206 && range && offset !== range[1] + 1) ||
            (response.status === 200 && total && offset !== total)
          )
            throw new Error(`${assetLabel} download terminated early.`);
          completed = !total || offset === total;
          if (!completed && attempt === 2) throw new Error(`${assetLabel} download is incomplete.`);
        } catch (error) {
          if (error instanceof InvalidDownload || timeout.aborted || attempt === 2) throw error;
          offset = await stat(part).then(
            (file) => file.size,
            () => 0,
          );
        }
      }
    }
    if (sha256) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(part, { signal: timeout })) hash.update(chunk);
      if (hash.digest('hex') !== sha256)
        throw new InvalidDownload(`${assetLabel} SHA-256 mismatch.`);
    }
  } catch (error) {
    if (error instanceof InvalidDownload) await rm(part, { force: true });
    throw error;
  }
}

export const downloadFfmpegAsset = downloadComponentAsset;

function byteCeiling(maxBytes: number) {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      callback(
        bytes > maxBytes ? new Error('Extracted FFmpeg file exceeds the size limit.') : null,
        chunk,
      );
    },
  });
}

async function officialChecksum(request: typeof fetch, signal: AbortSignal) {
  const response = await request(`${official}.sha256`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  if (response.ok && response.body) {
    for await (const chunk of Readable.fromWeb(response.body as ReadableStream<Uint8Array>)) {
      bytes += chunk.length;
      if (bytes > 4096) break;
      chunks.push(chunk);
    }
  } else await response.body?.cancel();
  const hash = Buffer.concat(chunks).toString().trim().split(/\s+/u)[0]?.toLowerCase();
  if (bytes > 4096 || !hash || !/^[a-f\d]{64}$/u.test(hash))
    throw new Error('Unable to verify the Gyan SHA-256 file.');
  return hash;
}

export async function extractFfmpeg(
  dir: string,
  source: string,
  stage: string,
  request: typeof fetch,
  signal: AbortSignal,
  progress: JobContext['progress'],
) {
  const cache = await managedComponentPath(
    dir,
    join(extensionsDirectory(), '.downloads', 'ffmpeg'),
  );
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const downloaded: string[] = [];
  const get = async (address: string, label: string, sha256?: string, bytes?: number) => {
    const url = new URL(address);
    const hash = createHash('sha256')
      .update(url.href + '\n' + (sha256 ?? ''))
      .digest('hex')
      .slice(0, 32);
    const part = await managedComponentPath(dir, join(cache, hash + '.part'));
    await downloadFfmpegAsset({
      url,
      part,
      source: label,
      maxBytes: bytes ?? limit,
      bytes,
      sha256,
      request,
      signal,
      progress,
    });
    downloaded.push(part);
    return part;
  };
  if (source === 'npmmirror') {
    for (const asset of ffmpegMirrorAssets) {
      const part = await get(
        `${mirror}/${asset.name}`,
        `npmmirror / ${asset.output}`,
        asset.sha256,
        asset.bytes,
      );
      progress('component-unpack', '解压并校验媒体工具', { detail: 'npmmirror' });
      await pipeline(
        createReadStream(part),
        createGunzip(),
        byteCeiling(asset.output === 'LICENSE' ? 1024 ** 2 : limit),
        createWriteStream(join(stage, asset.output), { flags: 'wx', mode: 0o700 }),
        { signal },
      );
    }
  } else {
    const isOfficial = source === 'gyan';
    const checksum = isOfficial
      ? await officialChecksum(request, signal)
      : process.env.LISTENING_FFMPEG_DOWNLOAD_SHA256?.toLowerCase();
    if (checksum !== undefined && !/^[a-f\d]{64}$/u.test(checksum))
      throw new Error('Invalid FFmpeg SHA-256.');
    const address = isOfficial ? official : source;
    const label = new URL(address).hostname;
    const part = await get(address, label, checksum);
    progress('component-unpack', '解压并校验媒体工具', { detail: label });
    const zip = await JSZip.loadAsync(await readFile(part, { signal }));
    for (const name of [...MEDIA_TOOLS.map(mediaToolFile), 'LICENSE']) {
      const files = Object.values(zip.files).filter(
        (entry) =>
          !entry.dir &&
          entry.name.split('/').at(-1)?.toLowerCase() === name.toLowerCase() &&
          (!entry.unsafeOriginalName || entry.unsafeOriginalName === entry.name),
      );
      if (name === 'LICENSE' && files.length !== 1) continue;
      if (files.length !== 1) throw new Error(`FFmpeg ZIP needs one ${name}.`);
      await pipeline(
        files[0].nodeStream(),
        byteCeiling(name === 'LICENSE' ? 1024 ** 2 : limit),
        createWriteStream(join(stage, name), { flags: 'wx', mode: 0o700 }),
        { signal },
      );
    }
  }
  for (const tool of MEDIA_TOOLS) {
    const output = join(stage, mediaToolFile(tool));
    restrictFilePermissions(output, 0o700);
    const version = await runTool(output, ['-version'], 5000, signal);
    if (
      !version.startsWith(`${tool} version `) ||
      (source === 'npmmirror' && !version.startsWith(`${tool} version 6.1.1`))
    )
      throw new Error(`FFmpeg version check failed for ${tool}.`);
  }
  await Promise.all(downloaded.map((part) => rm(part, { force: true })));
}
