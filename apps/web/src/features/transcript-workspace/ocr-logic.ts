import type { SubtitleRegion } from '../../api/proposed';
import { translate, type Locale } from '../../i18n/messages';

export function sampleTimes(startMs: number, endMs: number, count = 6): number[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return [];
  if (endMs === startMs) return [Math.round(startMs)];
  const steps = Math.max(2, Math.floor(count));
  return Array.from({ length: steps }, (_, index) =>
    Math.round(startMs + ((endMs - startMs) * index) / (steps - 1)),
  );
}

export function sameSubtitleRegion(left: SubtitleRegion, right: SubtitleRegion): boolean {
  return (
    left.top === right.top &&
    left.bottom === right.bottom &&
    left.left === right.left &&
    left.right === right.right
  );
}

export function selectedOcrRange(
  wholeMaterial: boolean,
  startText: string,
  endText: string,
  durationMs: number,
) {
  if (wholeMaterial) return { startMs: null, endMs: null };
  const start = Number(startText) * 1000;
  const end = Number(endText) * 1000;
  if (
    !Number.isFinite(start) ||
    start < 0 ||
    !Number.isFinite(end) ||
    end <= start ||
    end > durationMs
  )
    return null;
  const startMs = Math.round(start);
  const endMs = Math.round(end);
  return endMs > startMs ? { startMs, endMs } : null;
}

export function formatOcrEstimate(
  seconds: number | null,
  engineLabel = '本地 CPU',
  locale: Locale = 'zh-CN',
): string {
  if (seconds === null)
    return translate(
      locale,
      engineLabel === '视觉 API'
        ? '视觉 API 整段速率待测'
        : '本地 CPU 整段速率待测（首次识别后校准）',
    );
  const label = translate(locale, engineLabel);
  if (seconds < 60) return translate(locale, '{0} 约 {1} 秒', undefined, [label, seconds]);
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder
    ? translate(locale, '{0} 约 {1} 分 {2} 秒', undefined, [label, minutes, remainder])
    : translate(locale, '{0} 约 {1} 分钟', undefined, [label, minutes]);
}
