import { StudioSummary } from './studio-summary';
import { useCopy } from '../i18n/context';
import { Check, CircleAlert, CircleDashed, LoaderCircle, Minus } from 'lucide-react';
import type {
  TaskProgress,
  TaskProgressStep,
  TaskProgressStepStatus,
  TaskStatus,
} from '@listening/contracts';
import { useEffect, useState } from 'react';
import {
  formatBytes,
  formatClock,
  formatMeasuredAmount,
  useProgressRate,
} from '../lib/progress-units';
import './task-progress.css';

const stepLabels: Record<TaskProgressStepStatus, string> = {
  running: '进行中',
  completed: '完成',
  warning: '有提示',
  failed: '失败',
  cancelled: '已停止',
  skipped: '跳过',
};

export function TaskProgressPanel({
  progress,
  taskStatus,
  taskRunId,
}: {
  progress: TaskProgress;
  taskStatus: TaskStatus;
  taskRunId?: string;
}) {
  const t = useCopy();
  const [now, setNow] = useState(Date.now());
  const active = taskStatus === 'running' && progress.runId === taskRunId;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const current = progress.steps.find((step) => step.key === progress.currentStepKey);
  const totalElapsed = elapsed(
    progress.startedAt,
    active ? new Date(now).toISOString() : progress.updatedAt,
  );
  const finishedSteps = progress.steps.filter((step) => step.status !== 'running').length;
  const measured = current ? measuredFraction(current) : undefined;
  const currentRunning = active && current?.status === 'running';
  const visualProgress = measured ?? (current?.status === 'completed' ? 1 : undefined);
  const rate = useProgressRate(
    current && currentRunning && current.unit === 'bytes'
      ? `${progress.runId}:${current.key}`
      : null,
    current?.completedUnits,
    current?.totalUnits,
    now,
  );
  const amount = current ? formatMeasuredAmount(current) : null;

  return (
    <section className="task-progress-panel" aria-label={t('详细处理进度')}>
      <div className="task-progress-summary">
        <div>
          <strong>{t(current?.label ?? '等待处理阶段')}</strong>
          {progress.steps.length > 1 ? (
            <span>
              {t('已结束 {0}/{1} 个阶段', undefined, [finishedSteps, progress.steps.length])}
            </span>
          ) : null}
        </div>
        <time>{t('已耗时 {0}', undefined, [formatElapsed(totalElapsed)])}</time>
      </div>
      {current ? (
        <div className="task-progress-current">
          <div
            className={
              'task-progress-track' +
              (currentRunning && measured === undefined ? ' is-indeterminate' : '') +
              (!currentRunning && measured === undefined ? ' is-paused' : '')
            }
            role="progressbar"
            data-status={current.status}
            aria-label={t(current.label)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              visualProgress === undefined ? undefined : Math.round(visualProgress * 100)
            }
            aria-valuetext={
              measured !== undefined
                ? `${Math.round(measured * 100)}%`
                : current?.status === 'completed'
                  ? t('阶段已完成')
                  : current?.status === 'failed'
                    ? t('阶段失败')
                    : current?.status === 'cancelled'
                      ? t('已停止')
                      : current?.status === 'skipped'
                        ? t('阶段已跳过')
                        : t('正在处理，暂时无法估计进度')
            }
          >
            <span
              style={
                visualProgress === undefined ? undefined : { width: `${visualProgress * 100}%` }
              }
            />
          </div>
          <div className="task-progress-current-meta">
            <span>
              {current.detail
                ? t(current.detail)
                : currentRunning && visualProgress === undefined
                  ? t('正在处理，暂时无法估计进度')
                  : null}
            </span>
            <span>
              {visualProgress !== undefined
                ? `${Math.round(visualProgress * 100)}%`
                : currentRunning
                  ? formatElapsed(elapsed(current.startedAt, new Date(now).toISOString()))
                  : t(stepLabels[current.status])}
            </span>
          </div>
          {hasCounts(current) || rate.perSecond !== null ? (
            <div className="task-progress-counts">
              {current.matchedWords !== undefined ? (
                <span>
                  {t('词 {0}/', undefined, [current.matchedWords])}
                  {current.totalWords ?? t('未知')}
                </span>
              ) : null}
              {current.matchedSegments !== undefined ? (
                <span>
                  {t('句段 {0}/', undefined, [current.matchedSegments])}
                  {current.totalSegments ?? t('未知')}
                </span>
              ) : null}
              {amount ? (
                <span>{t(amount)}</span>
              ) : current.completedUnits !== undefined && current.totalUnits !== undefined ? (
                <span>
                  {current.completedUnits}/{current.totalUnits} {t(current.unitLabel ?? '项')}
                </span>
              ) : null}
              {rate.perSecond !== null ? (
                <span>
                  {formatBytes(rate.perSecond)}/s
                  {rate.remainingMs !== null
                    ? t(' · 剩余约 {0}', undefined, [formatClock(rate.remainingMs)])
                    : ''}
                </span>
              ) : null}
              {current.processedMs !== undefined && current.durationMs !== undefined ? (
                <span>
                  {t('音频 {0}/{1}', undefined, [
                    formatElapsed(current.processedMs),
                    formatElapsed(current.durationMs),
                  ])}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {progress.steps.length > 1 || taskStatus === 'failed' || taskStatus === 'cancelled' ? (
        <details
          className="task-progress-history"
          open={taskStatus === 'failed' || taskStatus === 'cancelled'}
        >
          <StudioSummary>{t('阶段记录（{0}）', undefined, [progress.steps.length])}</StudioSummary>
          <ol>
            {progress.steps.map((step) => (
              <ProgressStep
                key={step.key}
                step={step}
                now={active ? now : Date.parse(progress.updatedAt)}
                active={active}
              />
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}

export function TaskRunProgressSummary({ progress }: { progress: TaskProgress }) {
  const t = useCopy();
  return (
    <ul className="task-run-progress-summary">
      {progress.steps.map((step) => (
        <li key={step.key}>
          <span>{t(step.label)}</span>
          <span>
            {t(stepLabels[step.status])} ·{' '}
            {formatElapsed(elapsed(step.startedAt, step.finishedAt ?? step.updatedAt))}
          </span>
          {step.detail ? <small>{t(step.detail)}</small> : null}
        </li>
      ))}
    </ul>
  );
}

function ProgressStep({
  step,
  now,
  active,
}: {
  step: TaskProgressStep;
  now: number;
  active: boolean;
}) {
  const t = useCopy();
  const duration = elapsed(
    step.startedAt,
    step.finishedAt ?? (step.status === 'running' ? new Date(now).toISOString() : step.updatedAt),
  );
  const Icon =
    step.status === 'completed'
      ? Check
      : step.status === 'warning' || step.status === 'failed'
        ? CircleAlert
        : step.status === 'cancelled' || step.status === 'skipped'
          ? Minus
          : step.status === 'running'
            ? LoaderCircle
            : CircleDashed;
  return (
    <li className={'task-progress-step task-progress-step--' + step.status}>
      <Icon
        size={15}
        aria-hidden="true"
        className={active && step.status === 'running' ? 'spin' : undefined}
      />
      <div>
        <div className="task-progress-step-title">
          <strong>{t(step.label)}</strong>
          <span>
            {t(stepLabels[step.status])} · {formatElapsed(duration)}
          </span>
        </div>
        {step.detail ? <p>{t(step.detail)}</p> : null}
      </div>
    </li>
  );
}

function measuredFraction(step: TaskProgressStep): number | undefined {
  if (step.measuredProgress !== undefined) return Math.max(0, Math.min(1, step.measuredProgress));
  if (step.completedUnits !== undefined && step.totalUnits !== undefined && step.totalUnits > 0)
    return Math.max(0, Math.min(1, step.completedUnits / step.totalUnits));
  return undefined;
}

function hasCounts(step: TaskProgressStep): boolean {
  return (
    step.matchedWords !== undefined ||
    step.matchedSegments !== undefined ||
    step.completedUnits !== undefined ||
    (step.processedMs !== undefined && step.durationMs !== undefined)
  );
}

function elapsed(start: string, end: string): number {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  return Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
}

function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, '0')}`;
}
