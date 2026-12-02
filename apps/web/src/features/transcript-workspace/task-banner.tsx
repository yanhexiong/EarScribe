import { Check, CircleAlert, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TaskSummary } from '@listening/contracts';
import { useTask } from './use-task';
import { formatBytes, useProgressRate } from '../../lib/progress-units';
import { formatTaskDuration, taskBannerProgress } from './task-banner-logic';
import { useLanguage } from '../../i18n/context';
import type { Message } from '../../i18n/messages';
import './task-banner.css';

export function TaskBanner({
  taskId,
  title,
  successText,
  failureAction,
  onDismiss,
  onSettled,
  linkHref,
  resultHref,
  details,
  cancelLabel = '取消',
}: {
  taskId: string;
  title: string;
  successText?: (task: TaskSummary) => string;
  failureAction?: React.ReactNode;
  onDismiss?: () => void;
  /** Called once per task when it reaches a final status. */
  onSettled?: (task: TaskSummary) => void;
  linkHref?: string;
  resultHref?: string;
  details?: React.ReactNode;
  cancelLabel?: string;
}) {
  const { locale, t } = useLanguage();
  const { task, error, loading, notFound, cancel } = useTask(taskId);
  const active = task ? task.status === 'queued' || task.status === 'running' : !notFound;
  const failed = task?.status === 'failed' || notFound;
  const cancelled = task?.status === 'cancelled';
  const complete = task?.status === 'succeeded' || task?.status === 'needs_review';
  const taskHref = linkHref ?? '/jobs?task=' + encodeURIComponent(taskId);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  const progress = task ? taskBannerProgress(task, now, locale) : null;
  const step = progress?.step ?? null;
  const rate = useProgressRate(
    active && step?.unit === 'bytes'
      ? `${taskId}:${task?.progress?.runId ?? ''}:${step.key}`
      : null,
    step?.completedUnits,
    step?.totalUnits,
    now,
  );
  // Transfers can resume halfway, so their remaining time comes from the recent speed rather
  // than from the average since the step started.
  const remainingMs =
    step?.unit === 'bytes' ? rate.remainingMs : (progress?.estimatedRemainingMs ?? null);
  const settledTask = useRef('');
  useEffect(() => {
    if (!task || !onSettled || settledTask.current === task.id) return;
    if (!['succeeded', 'needs_review', 'failed', 'cancelled'].includes(task.status)) return;
    settledTask.current = task.id;
    onSettled(task);
  }, [onSettled, task]);
  const failureText = notFound
    ? error || '任务不存在，请从获取文稿入口重新提交。'
    : task?.error && /[\u3400-\u9fff]/.test(task.error)
      ? task.error
      : '处理任务失败，请检查引擎配置后重试。';

  return (
    <section
      className="transcript-task-banner"
      aria-live="polite"
      data-status={task?.status ?? 'loading'}
    >
      <div className="transcript-task-banner__heading">
        {active ? <LoaderCircle size={18} className="spin" /> : null}
        {complete ? <Check size={18} aria-hidden="true" /> : null}
        {failed || cancelled ? <CircleAlert size={18} aria-hidden="true" /> : null}
        <strong>{t(title)}</strong>
        {active ? (
          <span
            role={error ? 'alert' : undefined}
            data-tooltip={error ? t('状态提示：{0}', undefined, [t(error)]) : undefined}
            aria-label={error ? t('状态提示：{0}', undefined, [t(error)]) : undefined}
          >
            {error ? (
              <>
                {t(' · 状态提示：')}
                {t(error)}
                {t(' · 可查看任务或稍后重试 · 当前阶段：')}
                {t(progress?.label ?? task?.stage ?? '等待处理')}
              </>
            ) : (
              <>
                {' · '}
                {t(progress?.label ?? task?.stage ?? (loading ? '正在读取进度' : '等待处理'))}
                {progress?.unitText ? ' · ' + t(progress.unitText) : ''}
                {rate.perSecond !== null ? ` · ${formatBytes(rate.perSecond)}/s` : ''}
              </>
            )}
          </span>
        ) : (
          <span role={failed || cancelled ? 'alert' : complete ? 'status' : undefined}>
            {' · '}
            {t(
              complete
                ? (successText?.(task) ?? '处理完成。')
                : failed
                  ? failureText
                  : cancelled
                    ? '任务已取消。'
                    : error || '状态暂不可用。',
            )}
          </span>
        )}
      </div>
      {active ? (
        <>
          {step?.detail &&
          ['component-download', 'component-source-fallback', 'component-unpack'].includes(
            step.key,
          ) ? (
            <p className="transcript-task-banner__timing">{t(step.detail)}</p>
          ) : null}
          <div
            className={
              'transcript-task-banner__track' +
              (!progress || progress.fraction === null ? ' is-indeterminate' : '')
            }
            role="progressbar"
            aria-label={t(progress?.label ?? '任务进度')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              progress?.fraction == null ? undefined : Math.round(progress.fraction * 100)
            }
          >
            <span
              style={
                progress?.fraction == null ? undefined : { width: `${progress.fraction * 100}%` }
              }
            />
          </div>
          <p className="transcript-task-banner__timing" role="status">
            {remainingMs === null
              ? t('剩余时间待测')
              : t('剩余约 {0}', 'About {0} remaining', [formatRemaining(remainingMs, t)])}
            {' · '}
            {t('已耗时')} {formatTaskDuration(progress?.elapsedMs ?? 0)}
          </p>
        </>
      ) : null}
      {details}
      <div className="transcript-task-banner__actions">
        {complete && resultHref ? <Link to={resultHref}>{t('查看新版本')}</Link> : null}
        <Link to={taskHref}>{t('查看任务')}</Link>
        {active ? (
          <button
            type="button"
            className="button button--quiet button--small"
            onClick={() => void cancel()}
          >
            <X size={14} />
            {t(cancelLabel)}
          </button>
        ) : null}
        {!active && onDismiss ? (
          <button
            type="button"
            className="icon-button"
            aria-label={t('关闭处理结果')}
            onClick={onDismiss}
          >
            <X size={16} />
          </button>
        ) : null}
      </div>
      {failed ? (
        <div className="transcript-task-banner__failure-action">{failureAction}</div>
      ) : null}
    </section>
  );
}

function formatRemaining(milliseconds: number, t: Message): string {
  const totalSeconds = Math.max(1, Math.round(milliseconds / 1000));
  return totalSeconds < 60
    ? t('{0} 秒', '{0} seconds', [totalSeconds])
    : formatTaskDuration(milliseconds);
}
