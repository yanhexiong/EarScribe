import { createHash } from 'node:crypto';
import {
  ENGLISH_CTC_ENGINE,
  processTextDocument,
  type AudioTextAlignmentResult,
  type ParsedDocument,
} from '@listening/materials';
import { hasLocalAlignment, type StoredMedia } from '@listening/runtime';
import { runJobAcousticAlignment } from '../job-acoustic-alignment.js';
import { mergeTranscriptionChunks, type TranscribedChunk } from '../merge-transcriptions.js';
import type { ValidatedGeneration } from './types.js';

export interface MatchedAlignment {
  parsed: ParsedDocument;
  aligned: AudioTextAlignmentResult;
  words: ReturnType<typeof mergeTranscriptionChunks>['words'];
  merged: ReturnType<typeof mergeTranscriptionChunks>;
  chunkCount: number;
}

export async function matchTranscriptToAudio(
  generation: ValidatedGeneration,
  media: StoredMedia,
  startMs: number,
  endMs: number,
  transcribed: TranscribedChunk[],
): Promise<MatchedAlignment> {
  const { adapters, operations, processingConfig } = generation;
  const merged = mergeTranscriptionChunks(transcribed);
  const { words, text: transcriptText } = merged;
  generation.alignmentWarnings.push(...merged.warnings);
  let parsed = generation.parsed;

  if (generation.shouldTranscribe) {
    operations.finishStep(
      'merge-transcription',
      `已合并 ${merged.mergedBoundaries} 处重叠；${merged.warnings.length} 处交界需试听校对`,
      merged.warnings.length ? 'warning' : 'completed',
    );
    operations.progress('parse-transcript', '解析并预处理转写文字', {
      detail: `${transcriptText.length} 个字符，${words.length} 个 ASR 词级时间戳；统一分句，不把音频块边界当作换行`,
    });
    parsed = await adapters.parser.parse({ format: 'text', content: transcriptText });
  }
  if (!parsed) throw new Error('语音识别没有生成可用文字');
  parsed = processTextDocument(parsed, processingConfig, { split: false });
  if (generation.shouldTranscribe)
    operations.finishStep(
      'parse-transcript',
      `预处理完成：${parsed.segments.length} 个文字段，保留词级时间戳`,
    );

  let aligned: AudioTextAlignmentResult;
  if (words.length) {
    aligned = await alignWithWordTimestamps(generation, media, parsed, words, transcriptText);
  } else if (
    generation.shouldTranscribe &&
    generation.runtime.desktop &&
    !hasLocalAlignment(generation.runtime.dir)
  ) {
    const hint = '云端转写未提供词级时间戳，已保留文字。可手动校对时间，或在设置中下载对齐组件。';
    generation.alignmentWarnings.push(hint);
    operations.progress('match-timestamps', '保留云端转写文字', {
      status: 'warning',
      detail: hint,
    });
    aligned = await adapters.aligner.align({
      document: parsed,
      audio: { mediaId: media.id, durationMs: media.durationMs, originalOffsetMs: 0 },
    });
  } else {
    aligned = await alignWithAcousticModel(generation, media, parsed, startMs, endMs);
  }
  return { parsed, aligned, words, merged, chunkCount: transcribed.length };
}

async function alignWithWordTimestamps(
  generation: ValidatedGeneration,
  media: StoredMedia,
  parsed: ParsedDocument,
  words: MatchedAlignment['words'],
  transcriptText: string,
): Promise<AudioTextAlignmentResult> {
  const { adapters, operations } = generation;
  const speechConfig = generation.configs.speech;
  if (!speechConfig) throw new Error('请先配置语音转写服务');
  operations.progress('match-timestamps', '匹配 ASR 词级时间戳与原文', {
    detail: `${words.length} 个转写词带有时间戳`,
  });
  const aligned = await adapters.aligner.align({
    document: parsed,
    audio: { mediaId: media.id, durationMs: media.durationMs, originalOffsetMs: 0 },
    timedTranscript: {
      words,
      transcriptText,
      provider: speechConfig.model,
    },
  });
  operations.finishStep('match-timestamps', `词级时间戳匹配完成，共 ${words.length} 个候选词`);
  return aligned;
}

async function alignWithAcousticModel(
  generation: ValidatedGeneration,
  media: StoredMedia,
  parsed: ParsedDocument,
  startMs: number,
  endMs: number,
): Promise<AudioTextAlignmentResult> {
  const { adapters, job, operations, runtime } = generation;
  operations.progress('acoustic-alignment', '声学对齐：匹配原文与录音', {
    detail: '英文 CTC：首次下载与校验、分块推理、词级定位及 DTW 交叉检查分别报告进度',
  });
  const cacheKey = acousticCheckpointKey(media, startMs, endMs, parsed);
  const cached = job.checkpoints[cacheKey] as unknown as AudioTextAlignmentResult | undefined;
  if (cached) {
    operations.progress('acoustic-alignment', '复用已保存的声学对齐结果', {
      status: 'completed',
      detail: `检查点包含 ${cached.matchedWordCount}/${cached.sourceWordCount} 个已匹配词`,
      matchedWords: cached.matchedWordCount,
      totalWords: cached.sourceWordCount,
    });
    return cached;
  }

  operations.progress('prepare-acoustic-audio', '准备声学分析音频片段', {
    detail: `${Math.round((endMs - startMs) / 1000)} 秒原始音频，保持时间偏移 ${startMs} 毫秒`,
  });
  const aligned = await runJobAcousticAlignment({
    dataDir: runtime.dir,
    jobId: job.id,
    runId: job.runId,
    jobs: runtime.jobs,
    media,
    startMs,
    endMs,
    document: parsed,
    aligner: adapters.acousticAligner,
    clipAudio: adapters.clipAudio,
    onStage: (key, event) =>
      operations.progress(key, `声学计算：${event.label}`, {
        status: event.status,
        detail:
          event.durationMs === undefined
            ? '当前阶段处理中，算法没有报告可测量的百分比'
            : `该阶段报告用时 ${Math.round(event.durationMs)} 毫秒`,
      }),
  });
  operations.finishStep('prepare-acoustic-audio', '已准备整轨缓存与本次对齐音频');
  runtime.jobs.assertActive(job.id, job.runId);
  if (!aligned.warnings.some((warning) => warning.code === 'english_ctc_fallback'))
    operations.checkpoint(cacheKey, aligned);
  operations.progress('acoustic-alignment', '声学匹配结果已返回', {
    status: 'completed',
    detail: `匹配 ${aligned.matchedWordCount}/${aligned.sourceWordCount} 个词`,
    matchedWords: aligned.matchedWordCount,
    totalWords: aligned.sourceWordCount,
    matchedSegments: aligned.segments.filter(
      (segment) => segment.timeStartMs !== null && segment.timeEndMs !== null,
    ).length,
    totalSegments: aligned.segments.length,
  });
  return aligned;
}

function acousticCheckpointKey(
  media: StoredMedia,
  startMs: number,
  endMs: number,
  parsed: ParsedDocument,
): string {
  return (
    'acoustic-' +
    createHash('sha256')
      .update(
        JSON.stringify({
          engine: ENGLISH_CTC_ENGINE,
          media: media.sha256,
          start: startMs,
          end: endMs,
          document: parsed,
        }),
      )
      .digest('hex')
  );
}
