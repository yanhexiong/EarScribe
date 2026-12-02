import { defaultAudioProcessingConfig } from '@listening/contracts';
import type { StoredMedia } from '@listening/runtime';
import { matchTranscriptToAudio } from './alignment-matching.js';
import { planAudioTranscription, transcribeAudioChunks } from './alignment-transcription.js';
import { saveAlignedRevision } from './save-alignment.js';
import type { PreparedGeneration, ValidatedGeneration } from './types.js';

export async function runAlignmentStage(
  generation: ValidatedGeneration,
): Promise<PreparedGeneration> {
  let { revision, parsed } = generation;
  if (generation.shouldAlign && !generation.job.checkpoints.alignedRevisionId) {
    const aligned = await alignNewRevision(generation);
    revision = aligned.revision;
    parsed = aligned.parsed;
  }
  if (generation.shouldAlign) {
    if (generation.job.checkpoints.alignedRevisionId && !generation.job.checkpoints.generatedOutput)
      generation.operations.progress('restore-alignment', '复用已完成的音文匹配结果', {
        status: 'completed',
        detail: '从任务检查点读取已保存的音文定位结果',
      });
  }
  if (!revision || !parsed) throw new Error('没有可用文字');
  return { ...generation, revision, parsed };
}

async function alignNewRevision(generation: ValidatedGeneration): Promise<PreparedGeneration> {
  const { media, operations, shouldTranscribe, configs } = generation;
  if (!media) throw new Error('缺少对应音频');
  if (shouldTranscribe && !configs.speech) throw new Error('请先配置语音转写服务');
  const range = prepareAudioRange(generation, media);
  await reportSilenceAnalysis(generation, media);
  const plan = await planAudioTranscription(generation, media, range.startMs, range.endMs);
  generation.alignmentWarnings.push(...plan.warnings);
  const transcribed = await transcribeAudioChunks(generation, media, plan.chunks);
  if (shouldTranscribe) operations.progress('merge-transcription', '合并重叠转写文字');
  const match = await matchTranscriptToAudio(
    generation,
    media,
    range.startMs,
    range.endMs,
    transcribed,
  );
  return saveAlignedRevision(generation, match);
}

function prepareAudioRange(
  generation: ValidatedGeneration,
  media: StoredMedia,
): { startMs: number; endMs: number } {
  const { job, operations } = generation;
  operations.progress('prepare-audio', '准备原始音频与文字');
  const startMs = Number(job.input.startMs ?? 0);
  const endMs = Number(job.input.endMs ?? media.durationMs);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    startMs < 0 ||
    endMs <= startMs ||
    endMs > media.durationMs + 50
  )
    throw new Error('音频范围超出材料时长');
  if (
    generation.revision &&
    !generation.shouldTranscribe &&
    (startMs !== 0 || endMs !== media.durationMs)
  )
    throw new Error('已有原文的声学对齐需要整段录音；局部范围请在时间轴手动定位');
  operations.finishStep(
    'prepare-audio',
    `使用原始音频 ${Math.round(startMs / 1000)}–${Math.round(endMs / 1000)} 秒；时间戳保留原始偏移`,
  );
  return { startMs, endMs };
}

async function reportSilenceAnalysis(
  generation: ValidatedGeneration,
  media: StoredMedia,
): Promise<void> {
  const { operations, runtime, job } = generation;
  const audioConfig = generation.processingConfig.audio ?? defaultAudioProcessingConfig;
  if (!audioConfig.enabled) {
    operations.progress('silence-analysis', '静音区域分析已跳过', {
      status: 'skipped',
      detail: '解析规则库中的静音分析已关闭',
    });
    return;
  }

  operations.progress('silence-analysis', '检测长静音区间');
  try {
    const result = await operations.runAudioRegionAnalysis(media, audioConfig, 'reuse');
    operations.finishStep(
      'silence-analysis',
      result.reused
        ? `复用已有报告：${result.report.regions.length} 个区间；不改写音频或字幕时间`
        : `检测到 ${result.report.regions.length} 个静音区间；保留原始音频时间轴`,
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    try {
      runtime.jobs.assertActive(job.id, job.runId);
    } catch {
      throw error;
    }
    const warning =
      '静音区域分析失败，继续转写和音文对齐：' +
      (error instanceof Error ? error.message : '未知错误');
    generation.alignmentWarnings.push(warning);
    operations.finishStep('silence-analysis', warning, 'warning');
  }
}
