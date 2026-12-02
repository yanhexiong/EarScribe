import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioTextAlignmentResult } from './types.js';
export const SPEECH_ONSET_SHA256 =
  '1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3';
export const SPEECH_ONSET_URL =
  'https://raw.githubusercontent.com/snakers4/silero-vad/5cd7945676eb32225748052e2e6a0580e4686a08/src/silero_vad/data/silero_vad.onnx';
export interface SpeechRegion {
  startMs: number;
  endMs: number;
}
export function decodeSpeechRegions(value: unknown): SpeechRegion[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const regions: SpeechRegion[] = [];
  for (const item of value) {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('startMs' in item) ||
      !('endMs' in item) ||
      typeof item.startMs !== 'number' ||
      typeof item.endMs !== 'number' ||
      !Number.isFinite(item.startMs) ||
      !Number.isFinite(item.endMs) ||
      item.startMs < 0 ||
      item.endMs <= item.startMs
    )
      return undefined;
    regions.push({ startMs: item.startMs, endMs: item.endMs });
  }
  return regions;
}
export function markEarlySpeechOnsets(
  result: AudioTextAlignmentResult,
  regions: SpeechRegion[],
  offsetMs = 0,
) {
  if (
    regions.some(
      (r) =>
        !Number.isFinite(r.startMs) ||
        !Number.isFinite(r.endMs) ||
        r.startMs < 0 ||
        r.endMs <= r.startMs,
    )
  )
    throw new Error('Invalid speech onset ranges');
  regions = regions.map((r) => ({ startMs: r.startMs + offsetMs, endMs: r.endMs + offsetMs }));
  for (const segment of result.segments) {
    const begin = segment.timeStartMs;
    if (begin == null) continue;
    if (
      regions.some(
        (r) => begin - r.startMs > 100 && begin - r.startMs <= 200 && r.endMs >= begin + 100,
      )
    ) {
      segment.evidence = [
        ...new Set([
          ...segment.evidence,
          'speech_onset_precedes_ctc',
          'listening_review_recommended',
        ]),
      ];
    }
  }
  return result;
}

export function applySpeechOnsetReview(
  result: AudioTextAlignmentResult,
  value: unknown,
  offsetMs: number,
  reason: string,
) {
  const regions = decodeSpeechRegions(value);
  if (regions) return markEarlySpeechOnsets(result, regions, offsetMs);
  result.warnings.push({
    code: 'speech_onset_review_unavailable',
    sourceAnchor: null,
    message: `语音起音校验不可用；已保留 CTC 时间和原有试听标记：${reason}`,
  });
  return result;
}
/** Small pinned public model; verified cache and atomic publication, independent of learner data. */
export async function ensureSpeechOnsetModel(
  dir: string,
  options: { fetch?: typeof fetch; digest?: string } = {},
  signal?: AbortSignal,
  progress: (label: string, completed?: number, total?: number) => void = () => {},
) {
  signal?.throwIfAborted();
  const path = join(dir, 'silero-vad-v6.2.3.onnx');
  const expected = options.digest ?? SPEECH_ONSET_SHA256;
  const verify = async (file: string) => {
    signal?.throwIfAborted();
    if (
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex') !== expected
    )
      throw new Error('VAD 模型 SHA256 校验失败');
  };
  let exists = true;
  try {
    await access(path);
  } catch {
    exists = false;
  }
  if (exists) {
    await verify(path);
    return path;
  }
  await mkdir(dir, { recursive: true });
  const scratch = await mkdtemp(join(dir, '.vad-download-'));
  try {
    const response = await (options.fetch ?? fetch)(SPEECH_ONSET_URL, {
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(60000)]),
    });
    if (!response.ok || !response.body)
      throw new Error(`VAD 模型下载失败（HTTP ${response.status}）`);
    const temp = join(scratch, 'model.onnx');
    const file = await open(temp, 'wx');
    let done = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        signal?.throwIfAborted();
        await file.write(chunk);
        done += chunk.byteLength;
        progress(
          '下载 VAD 起音校验模型',
          done,
          Number(response.headers.get('content-length')) || undefined,
        );
      }
    } finally {
      await file.close();
    }
    await verify(temp);
    signal?.throwIfAborted();
    await rename(temp, path);
    return path;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
