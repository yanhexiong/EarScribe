import { processTextDocument } from '@listening/materials';
import { toSegments } from '@listening/runtime';
import { commitProcessedRevision, protectedBlankRanges } from '../process-material.js';
import type { PreparedGeneration, ValidatedGeneration } from './types.js';
import type { MatchedAlignment } from './alignment-matching.js';

export function saveAlignedRevision(
  generation: ValidatedGeneration,
  match: MatchedAlignment,
): PreparedGeneration {
  const { runtime, job, operations } = generation;
  let { parsed } = match;
  const { aligned, merged, words } = match;
  const matchedSegmentCount = aligned.segments.filter(
    (segment) => segment.timeStartMs !== null && segment.timeEndMs !== null,
  ).length;
  if (words.length)
    operations.progress('match-timestamps', 'ASR 词级时间戳已映射到原文', {
      status: 'completed',
      detail: `匹配 ${aligned.matchedWordCount}/${aligned.sourceWordCount} 个词；定位 ${matchedSegmentCount}/${aligned.segments.length} 段`,
      matchedWords: aligned.matchedWordCount,
      totalWords: aligned.sourceWordCount,
      matchedSegments: matchedSegmentCount,
      totalSegments: aligned.segments.length,
    });
  operations.progress('split-segments', '应用文字清洗规则并按标点切句', {
    detail: `输入 ${parsed.segments.length} 段，逗号、分号与句末标点按规则拆分`,
    matchedWords: aligned.matchedWordCount,
    totalWords: aligned.sourceWordCount,
    matchedSegments: matchedSegmentCount,
    totalSegments: aligned.segments.length,
  });
  parsed = processTextDocument(parsed, generation.processingConfig, {
    alignment: aligned,
    protectedRanges: protectedBlankRanges(runtime, job, generation.originalSegments),
  });
  const segments = toSegments(parsed);
  operations.finishStep(
    'split-segments',
    `生成 ${segments.length} 个句段；静音区间只记录为播放建议，不改变文字与绝对时间`,
    segments.some((segment) => segment.timeStartMs === null || segment.timeEndMs === null)
      ? 'warning'
      : 'completed',
  );
  operations.progress('save-alignment', '保存音文匹配与切句版本', {
    detail: `准备保存 ${segments.length} 段、${aligned.words.length} 个词的对齐结果`,
    matchedWords: aligned.matchedWordCount,
    totalWords: aligned.sourceWordCount,
    matchedSegments: matchedSegmentCount,
    totalSegments: aligned.segments.length,
  });
  const revision = commitProcessedRevision(runtime, job, {
    sourceRevision: generation.revision ?? undefined,
    originalSegments: generation.originalSegments,
    document: parsed,
    alignment: aligned,
    config: generation.processingConfig,
    processingOptions: generation.savedProcessingOptions,
    transcriptText: generation.shouldTranscribe ? merged.text : generation.revision?.transcriptText,
    transcribe: generation.shouldTranscribe,
  });
  operations.finishStep(
    'save-alignment',
    '已保存音文定位与切句结果，音频仍保留原始时间轴',
    revision.status === 'needs_review' ? 'warning' : 'completed',
  );
  operations.checkpoint('alignmentInfo', {
    method: aligned.method,
    provider: aligned.provider,
    segmentCount: segments.length,
    timedSegmentCount: segments.filter(
      (segment) => segment.timeStartMs != null && segment.timeEndMs != null,
    ).length,
    wordTimestampCount: aligned.words.filter(
      (word) => word.timeStartMs != null && word.timeEndMs != null,
    ).length,
  });
  if (generation.shouldTranscribe) {
    const speechConfig = generation.configs.speech;
    if (!speechConfig) throw new Error('请先配置语音转写服务');
    operations.checkpoint('transcriptionInfo', {
      provider: speechConfig.model,
      textCharacters: merged.text.length,
      wordTimestampCount: words.length,
      segmentTimestampCount: merged.segments.length,
      chunking: {
        strategy: 'pause-overlap-v1',
        chunkCount: match.chunkCount,
        overlapContextMs: 5000,
        mergedBoundaries: merged.mergedBoundaries,
        reviewBoundaries: merged.warnings.length,
      },
    });
  }
  return { ...generation, revision, parsed };
}
