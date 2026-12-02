import { Clipboard, RotateCcw } from 'lucide-react';
import type { TaskDetail, TaskSummary } from '@listening/contracts';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../i18n/context';
import { taskTypeTitle } from './task-summary-header';

export function TaskFailurePanel({
  task,
  summary,
  materialTitle,
  busy,
  onRetry,
}: {
  task: TaskDetail;
  summary: TaskSummary;
  materialTitle?: string;
  busy: boolean;
  onRetry: () => void;
}) {
  const { t, locale } = useLanguage();
  const [copyStatus, setCopyStatus] = useState<'ready' | 'copied' | 'error'>('ready');
  const heading = useRef<HTMLHeadingElement>(null);
  const failure = task.failure ?? {
    code: 'task_failed',
    stage: task.stage,
    message: task.error || t('任务失败', 'The task failed.'),
    at: task.updatedAt,
  };
  const { title, materialId, sourceId, sourceItemId } = summary.inputSummary;
  const resourceId = materialId || sourceItemId || sourceId || localResourceId(task.input);
  const target =
    [materialTitle || title, resourceId].filter(Boolean).join(' · ') ||
    urlHost(task.input.url) ||
    (['backup', 'derived_rebuild'].includes(task.type)
      ? t('本地工作区', 'Local workspace')
      : t('无目标资源', 'No target resource'));
  const fields: [string, string][] = [
    [t('错误代码', 'Error code'), failure.code],
    [t('处理阶段', 'Pipeline stage'), t(failure.stage)],
    [t('时间', 'Timestamp'), failure.at],
    [t('任务类型', 'Task type'), t(taskTypeTitle(task.type))],
    [t('任务 ID', 'Task ID'), task.id],
    [t('目标资源', 'Target resource'), target],
    [t('错误消息', 'Error message'), t(failure.message)],
  ];
  if ('cause' in failure && failure.cause)
    fields.push([t('底层原因', 'Underlying cause'), failure.cause]);
  if ('stderr' in failure && failure.stderr)
    fields.push([t('进程错误输出', 'Process stderr'), failure.stderr]);
  if ('stack' in failure && failure.stack)
    fields.push([t('调用堆栈', 'Stack trace'), failure.stack]);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [task.id]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        fields.map(([label, value]) => `${label}: ${value}`).join('\n\n'),
      );
      setCopyStatus('copied');
    } catch {
      setCopyStatus('error');
    }
  };

  return (
    <section className="task-failure-panel" aria-labelledby={`task-failure-${task.id}`}>
      <h3 ref={heading} tabIndex={-1} id={`task-failure-${task.id}`}>
        {t('错误详情', 'Error details')}
      </h3>
      <dl>
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {value === failure.at ? (
                <time dateTime={value}>{new Date(value).toLocaleString(locale)}</time>
              ) : (
                value
              )}
            </dd>
          </div>
        ))}
      </dl>
      <div className="task-failure-panel__actions">
        <button
          className="button button--outline button--small"
          type="button"
          onClick={() => void copy()}
        >
          <Clipboard size={14} aria-hidden="true" />
          {t('复制报错信息', 'Copy error details')}
        </button>
        <button
          className="button button--outline button--small"
          type="button"
          onClick={onRetry}
          disabled={busy}
        >
          <RotateCcw size={14} aria-hidden="true" />
          {t('重试任务', 'Retry')}
        </button>
        {copyStatus === 'copied' ? (
          <span role="status">{t('已复制错误详情', 'Error details copied')}</span>
        ) : null}
        {copyStatus === 'error' ? (
          <span role="alert">{t('无法复制错误详情', 'Error details could not be copied')}</span>
        ) : null}
      </div>
    </section>
  );
}

function urlHost(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value).host || undefined;
  } catch {
    return undefined;
  }
}

function localResourceId(input: TaskDetail['input']): string | undefined {
  for (const key of ['modelId', 'componentId', 'profile', 'shelfId', 'sessionId', 'exportId']) {
    const id = input[key];
    if (typeof id === 'string' && /^[a-z\d_.-][a-z\d/_.-]{0,127}$/iu.test(id)) return id;
  }
  return undefined;
}
