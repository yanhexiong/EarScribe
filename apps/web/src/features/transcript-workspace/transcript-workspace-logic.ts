import type { TaskSummary, SubtitleOcrPerformance } from '@listening/contracts';
import { translate, type Locale } from '../../i18n/messages';

export function estimateOcrDuration(
  durationMs: number | null,
  performance: Pick<SubtitleOcrPerformance, 'secondsPerFrame' | 'skipRatio'> | null,
  sampleFps = 4,
): number | null {
  if (
    durationMs === null ||
    durationMs <= 0 ||
    performance === null ||
    !Number.isFinite(performance.secondsPerFrame) ||
    performance.secondsPerFrame <= 0 ||
    !Number.isFinite(performance.skipRatio) ||
    performance.skipRatio < 0 ||
    performance.skipRatio > 1 ||
    !Number.isFinite(sampleFps) ||
    sampleFps <= 0
  )
    return null;
  const sampledFrames = Math.ceil((durationMs / 1000) * sampleFps);
  const selectedFrames = sampledFrames * Math.max(0, 1 - performance.skipRatio);
  return Math.round(selectedFrames * performance.secondsPerFrame * 1000);
}

export function estimateSpeechDuration(
  durationMs: number | null,
  secondsPerAudioSecond: number | null,
): number | null {
  if (
    durationMs === null ||
    durationMs <= 0 ||
    secondsPerAudioSecond === null ||
    !Number.isFinite(secondsPerAudioSecond) ||
    secondsPerAudioSecond <= 0
  )
    return null;
  return Math.round((durationMs / 1000) * secondsPerAudioSecond * 1000);
}

export function transcriptTaskResultText(
  task: Pick<TaskSummary, 'outputSummary'>,
  locale: Locale = 'zh-CN',
): string {
  const fields = task.outputSummary?.fields;
  const parts = [translate(locale, '识别已完成')];
  if (typeof fields?.segmentCount === 'number')
    parts.push(translate(locale, '生成 {0} 句', undefined, [fields.segmentCount]));
  if (typeof fields?.lowConfidenceCount === 'number' && fields.lowConfidenceCount > 0)
    parts.push(translate(locale, '{0} 句识别把握较低', undefined, [fields.lowConfidenceCount]));
  if (typeof fields?.translationCount === 'number' && fields.translationCount > 0)
    parts.push(translate(locale, '{0} 句带中文翻译', undefined, [fields.translationCount]));
  return parts.join(' · ') + translate(locale, '，新文稿版本已加入校对。');
}
