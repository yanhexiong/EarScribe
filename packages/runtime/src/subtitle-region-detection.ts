import { detectSubtitleBand, type SubtitleBandFrame } from '@listening/materials';
import { DomainError } from '@listening/domain';
import type { Runtime } from './runtime.js';
import type { SubtitleOcrEngine } from './subtitle-ocr.js';
import { previewSubtitleOcr } from './subtitle-ocr.js';
import { videoFrame, videoSourceView } from './video-picture.js';

export async function detectVideoSubtitleRegion(
  runtime: Runtime,
  materialId: string,
  engine: SubtitleOcrEngine,
  signal: AbortSignal,
) {
  const source = videoSourceView(runtime, materialId);
  if (source.status !== 'ready' || !source.durationMs || !source.width || !source.height)
    throw new DomainError('validation_error', '请先下载或上传视频画面，再自动检测字幕区域。');
  const count = 12;
  const durationMs = source.durationMs;
  const width = Math.min(engine.preferredWidth ?? 960, source.width);
  const height = Math.round((width * source.height) / source.width / 2) * 2;
  const timestampsMs = Array.from({ length: count }, (_, index) =>
    Math.floor((durationMs * (index + 1)) / (count + 1)),
  );
  const images: Buffer[] = [];
  for (const atMs of timestampsMs) {
    signal.throwIfAborted();
    images.push(await videoFrame(runtime, materialId, atMs, width, undefined, signal));
  }
  const preview = await previewSubtitleOcr(
    runtime,
    materialId,
    {
      region: { left: 0, right: 1, top: 0, bottom: 1 },
      lineFilter: 'all',
      timestampsMs,
    },
    engine,
    signal,
    false,
    { images },
  );
  const frames: SubtitleBandFrame[] = preview.frames.map((frame) => ({
    width,
    height,
    lines: frame.lines,
  }));
  return detectSubtitleBand(frames);
}
