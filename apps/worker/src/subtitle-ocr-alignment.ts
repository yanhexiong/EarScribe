import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  runtimeRecordDecoders,
  clipAudio,
  type Runtime,
  type StoredMedia,
} from '@listening/runtime';
import type { NewSegmentInput, SubtitleOcrTaskInput } from '@listening/contracts';
import {
  acousticRangeFitsSubtitle,
  deriveSegmentTimings,
  type AcousticAlignerPort,
  type AudioTextAlignmentResult,
  type ParsedDocument,
  type TextParserPort,
} from '@listening/materials';
import { prepareSubtitleAcoustics } from './subtitle-acoustic-preparation.js';
import type { AuthoringProgress } from './job-context.js';

type PreparedAcoustics = Awaited<ReturnType<typeof prepareSubtitleAcoustics>>;

export interface AlignSubtitleOcrInput {
  runtime: Runtime;
  taskInput: SubtitleOcrTaskInput;
  mediaId: string;
  durationMs: number;
  startMs: number;
  endMs: number;
  text: string;
  segments: NewSegmentInput[];
  parser: TextParserPort;
  aligner: AcousticAlignerPort;
  acoustics?: PreparedAcoustics;
  signal: AbortSignal;
  active(): void;
  progress: AuthoringProgress;
}

export interface AlignSubtitleOcrResult {
  segments: NewSegmentInput[];
  alignment?: AudioTextAlignmentResult;
  alignmentSourceSegments?: ParsedDocument['segments'];
  warnings: string[];
}

export async function alignSubtitleOcr(
  input: AlignSubtitleOcrInput,
): Promise<AlignSubtitleOcrResult> {
  const segments = input.segments;
  const warnings: string[] = [];
  let alignment: AudioTextAlignmentResult | undefined;
  let alignmentSourceSegments: ParsedDocument['segments'] | undefined;

  if (input.taskInput.timing !== 'align') return { segments, warnings };

  input.progress('align', '本地声学对齐');
  let cleanupPath: string | undefined;
  try {
    const media: StoredMedia = input.runtime.store.get(
      'media',
      input.mediaId,
      runtimeRecordDecoders.media,
    )!;
    const document = await input.parser.parse({ format: 'text', content: input.text });
    document.segments = segments.map((segment, ordinal) => {
      const anchor =
        document.segments.find(
          (parsed) =>
            parsed.startOffset <= segment.textStartOffset &&
            parsed.endOffset > segment.textStartOffset,
        ) ?? document.segments[0];
      if (!anchor) throw new Error('字幕文字无法解析为对齐片段');
      return {
        ...anchor,
        id: `subtitle-${ordinal}`,
        ordinal,
        text: segment.text,
        startOffset: segment.textStartOffset,
        endOffset: segment.textEndOffset,
        timeStartMs: segment.timeStartMs ?? null,
        timeEndMs: segment.timeEndMs ?? null,
        alignmentStatus: 'needs_review',
        confidence: null,
      };
    });
    alignmentSourceSegments = document.segments;
    let audioPath = join(input.runtime.dir, 'media', media.filename);
    let originalOffsetMs = 0;
    // Use canonical mono WAV; partial ranges retain one second of boundary context.
    await input.acoustics?.ready();
    if (input.acoustics?.clip) {
      audioPath = input.acoustics.clip.path;
      originalOffsetMs = input.acoustics.clip.offsetMs;
    } else {
      const clip = await clipAudio(
        input.runtime.dir,
        media,
        Math.max(0, input.startMs - 1000),
        Math.min(media.durationMs, input.endMs + 1000),
        'wav',
        input.signal,
      );
      cleanupPath = audioPath = clip.path;
      originalOffsetMs = clip.offsetMs;
    }
    alignment = await input.aligner.align({
      document,
      audioPath,
      audio: { mediaId: media.id, durationMs: media.durationMs, originalOffsetMs },
      signal: input.signal,
      onProgress: (event) =>
        input.progress(
          'align',
          '本地声学对齐',
          event.label,
          event.completed,
          event.total,
          event.unitLabel,
          event.unit,
        ),
    });
    warnings.push(...alignment.warnings.map((warning) => warning.message));
    applyAlignmentResult(segments, alignment, media.durationMs, warnings);
  } catch (error) {
    input.active();
    segments.forEach((segment) => (segment.alignmentStatus = 'needs_review'));
    warnings.push(
      '声学对齐未完成，已保留字幕时间：' + (error instanceof Error ? error.message : '未知错误'),
    );
  } finally {
    if (cleanupPath) await rm(cleanupPath, { force: true });
  }

  warnings.push(
    ...addSubtitlePlaybackPadding(
      segments,
      alignment,
      input.durationMs,
      input.taskInput.boundaryPadding,
    ),
  );

  return { segments, alignment, alignmentSourceSegments, warnings };
}

function applyAlignmentResult(
  segments: NewSegmentInput[],
  alignment: AudioTextAlignmentResult,
  mediaDurationMs: number,
  warnings: string[],
): void {
  for (const segment of segments) {
    const candidate = alignment.segments.find(
      (aligned) =>
        aligned.sourceStartOffset === segment.textStartOffset &&
        aligned.sourceEndOffset === segment.textEndOffset,
    );
    if (candidate)
      segment.alignmentReview = {
        engine: alignment.provider ?? 'unknown',
        modelSha256: alignment.modelSha256,
        confidence: candidate.confidence,
        needsListeningReview: candidate.evidence.includes('listening_review_recommended'),
        reasons: candidate.evidence,
      };
    const words = alignment.words.filter(
      (word) =>
        word.sourceStartOffset >= segment.textStartOffset &&
        word.sourceEndOffset <= segment.textEndOffset,
    );
    const completeBoundaries =
      !words.length ||
      [words[0]!, words.at(-1)!].every(
        (word) =>
          word.status !== 'unmatched' &&
          word.timeStartMs !== null &&
          word.timeEndMs !== null &&
          word.timeEndMs > word.timeStartMs,
      );
    if (
      candidate &&
      completeBoundaries &&
      candidate.timeStartMs !== null &&
      candidate.timeEndMs !== null &&
      Number.isFinite(candidate.timeStartMs) &&
      Number.isFinite(candidate.timeEndMs) &&
      candidate.timeStartMs >= 0 &&
      candidate.timeEndMs > candidate.timeStartMs &&
      candidate.timeEndMs <= mediaDurationMs &&
      (candidate.status === 'aligned' || candidate.status === 'needs_review') &&
      (alignment.provider?.startsWith('wav2vec2-base-960h-onnx-int8-') ||
        acousticRangeFitsSubtitle(
          { startMs: candidate.timeStartMs, endMs: candidate.timeEndMs },
          { startMs: segment.timeStartMs!, endMs: segment.timeEndMs! },
        ))
    ) {
      segment.timeStartMs = candidate.timeStartMs;
      segment.timeEndMs = candidate.timeEndMs;
    } else {
      segment.alignmentStatus = 'needs_review';
      warnings.push(
        completeBoundaries
          ? '部分句子对齐失败或声学时间偏离字幕超过 1.5 秒，已保留字幕时间，请试听复核。'
          : '部分句首或句尾缺少有效词级定位，未用不完整的声学结果截短句子；已保留字幕时间，请试听复核。',
      );
    }
  }
}

function addSubtitlePlaybackPadding(
  segments: NewSegmentInput[],
  alignment: AudioTextAlignmentResult | undefined,
  durationMs: number,
  boundaryPadding: SubtitleOcrTaskInput['boundaryPadding'],
): string[] {
  if (
    !alignment ||
    !segments.every(
      (segment) =>
        segment.timeStartMs != null &&
        segment.timeEndMs != null &&
        segment.timeStartMs >= 0 &&
        segment.timeEndMs > segment.timeStartMs &&
        segment.timeEndMs <= durationMs,
    )
  )
    return [];

  const timings = deriveSegmentTimings(
    segments.map((segment) => ({ startMs: segment.timeStartMs!, endMs: segment.timeEndMs! })),
    durationMs,
    boundaryPadding ?? { startMs: 80, endMs: 120 },
  );
  timings.forEach((timing, index) => {
    segments[index]!.timeStartMs = timing.timeStartMs;
    segments[index]!.timeEndMs = timing.timeEndMs;
    segments[index]!.playbackStartMs = timing.playbackStartMs;
    segments[index]!.playbackEndMs = timing.playbackEndMs;
  });
  return timings.some((timing) => timing.needsReview)
    ? ['部分声学范围交叠超过 250 ms 或顺序异常，未生成扩展播放范围；编辑边界已分开，请试听校对。']
    : [];
}
