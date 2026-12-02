import type { TaskSummary } from '@listening/contracts';
import { formatMeasuredAmount } from '../../lib/progress-units';
import { translate, type Locale } from '../../i18n/messages';

export function taskBannerProgress(task: TaskSummary, nowMs: number, locale: Locale = 'zh-CN') {
  const waitingLabel = task.status === 'queued' ? '排队中' : task.stage || '等待处理';
  const progress = task.progress;
  if (!progress) {
    return {
      label: waitingLabel,
      unitText: null,
      step: null,
      fraction: null,
      elapsedMs: elapsed(task.createdAt, nowMs),
      estimatedRemainingMs: null,
    };
  }

  const step = progress.steps.find((candidate) => candidate.key === progress.currentStepKey);
  const elapsedMs = elapsed(progress.startedAt, nowMs);
  const fraction = step?.status === 'completed' ? 1 : step ? measuredFraction(step) : null;
  const stepElapsedMs = step ? elapsed(step.startedAt, nowMs) : 0;
  const estimatedRemainingMs =
    fraction !== null && fraction > 0 && fraction < 1
      ? Math.round((stepElapsedMs / fraction) * (1 - fraction))
      : null;

  return {
    label: task.status === 'queued' ? '排队中' : step?.label || waitingLabel,
    unitText: !step
      ? null
      : (formatMeasuredAmount(step) ??
        (step.completedUnits !== undefined && step.totalUnits !== undefined
          ? `${translate(locale, step.unitLabel || '分块')} ${step.completedUnits}/${step.totalUnits}`
          : null)),
    step: step ?? null,
    fraction,
    elapsedMs,
    estimatedRemainingMs,
  };
}

export function formatTaskDuration(milliseconds: number): string {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

function measuredFraction(
  step: NonNullable<TaskSummary['progress']>['steps'][number],
): number | null {
  const value =
    step.measuredProgress ??
    (step.completedUnits !== undefined && step.totalUnits !== undefined && step.totalUnits > 0
      ? step.completedUnits / step.totalUnits
      : null);
  return value === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(1, value));
}

function elapsed(start: string, nowMs: number): number {
  const startMs = Date.parse(start);
  return Number.isFinite(startMs) ? Math.max(0, nowMs - startMs) : 0;
}
