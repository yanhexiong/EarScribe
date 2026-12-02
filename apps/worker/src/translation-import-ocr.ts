import type {
  SubtitleOcrPreviewFrame,
  TranslationImportCue,
  TranslationImportSource,
} from '@listening/contracts';
import { splitSourceChinese } from '@listening/contracts';
import {
  createConfiguredSubtitleOcrEngine,
  previewSubtitleOcr,
  videoFrameBatch,
  videoSourceView,
  withLocalInferenceSlot,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import type { JobContext } from './job-context.js';

const OCR_FRAME_BATCH_SIZE = 16;

export async function readOcrTranslationCues(
  context: JobContext,
  materialId: string,
  source: Extract<TranslationImportSource, { kind: 'ocr' }>,
  signal: AbortSignal,
): Promise<TranslationImportCue[]> {
  const video = videoSourceView(context.runtime, materialId);
  if (video.status !== 'ready' || !video.durationMs)
    throw new Error(video.reason ?? '请先准备视频画面，再识别画面中文字幕。');
  const startMs = source.rangeStartMs ?? 0;
  const endMs = Math.min(source.rangeEndMs ?? video.durationMs, video.durationMs);
  if (endMs <= startMs) throw new Error('字幕识别范围不在视频时长内。');
  const engine =
    context.adapters.subtitleOcr ??
    createConfiguredSubtitleOcrEngine(context.runtime.dir, source.engine);
  const ownsEngine = !context.adapters.subtitleOcr;
  try {
    const execute = (slotSignal: AbortSignal) =>
      recognizeOcrRange(context, materialId, source, engine, startMs, endMs, slotSignal);
    if (!engine.cleanupLocalText) return await execute(signal);
    return await withLocalInferenceSlot(
      context.runtime,
      context.job,
      signal,
      async (slotSignal) => {
        const close = () => engine.close?.();
        slotSignal.addEventListener('abort', close, { once: true });
        try {
          return await execute(slotSignal);
        } finally {
          slotSignal.removeEventListener('abort', close);
        }
      },
      () =>
        context.progress('translation-local-queue', '排队中', {
          detail: '等待其他本地 OCR 或语音转写任务完成',
        }),
    );
  } finally {
    if (ownsEngine) {
      engine.close?.();
      await engine.shutdown?.();
    }
  }
}

async function recognizeOcrRange(
  context: JobContext,
  materialId: string,
  source: Extract<TranslationImportSource, { kind: 'ocr' }>,
  engine: SubtitleOcrEngine,
  startMs: number,
  endMs: number,
  signal: AbortSignal,
): Promise<TranslationImportCue[]> {
  const stepMs = 1000 / source.sampleFps;
  const total = Math.ceil((endMs - startMs) / stepMs);
  const frames: SubtitleOcrPreviewFrame[] = [];
  for (let offset = 0; offset < total; offset += OCR_FRAME_BATCH_SIZE) {
    signal.throwIfAborted();
    const count = Math.min(OCR_FRAME_BATCH_SIZE, total - offset);
    const times = Array.from({ length: count }, (_, index) =>
      Math.floor(startMs + (offset + index) * stepMs),
    );
    context.progress('translation-ocr', '识别画面中文字幕', {
      completedUnits: offset,
      totalUnits: total,
      unit: 'count',
      unitLabel: '帧',
      detail: `${offset} / ${total} 帧`,
    });
    const images = await videoFrameBatch(
      context.runtime,
      materialId,
      times,
      engine.preferredWidth ?? 960,
      source.region,
      signal,
    );
    const result = await previewSubtitleOcr(
      context.runtime,
      materialId,
      { region: source.region, lineFilter: 'all', timestampsMs: times },
      engine,
      signal,
      false,
      { images },
    );
    frames.push(...result.frames);
  }
  context.progress('translation-ocr', '识别画面中文字幕', {
    completedUnits: total,
    totalUnits: total,
    unit: 'count',
    unitLabel: '帧',
    detail: `${total} / ${total} 帧`,
  });
  return ocrFramesToCues(frames, stepMs, endMs);
}

/** Preserve the observed Chinese timing, including lines excluded by English OCR filters. */
export function ocrFramesToCues(
  frames: readonly SubtitleOcrPreviewFrame[],
  stepMs: number,
  endMs: number,
): TranslationImportCue[] {
  const cues: TranslationImportCue[] = [];
  for (const frame of frames) {
    const text = frame.lines
      .map((line) => splitSourceChinese(line.text).chinese.trim())
      .filter(Boolean)
      .join('\n');
    const prior = cues.at(-1);
    const frameEnd = Math.min(endMs, frame.atMs + Math.ceil(stepMs));
    if (text && prior?.text === text && prior.timeEndMs !== null && frame.atMs <= prior.timeEndMs) {
      prior.timeEndMs = frameEnd;
    } else if (text) {
      cues.push({ text, timeStartMs: frame.atMs, timeEndMs: frameEnd });
    }
  }
  return cues;
}
