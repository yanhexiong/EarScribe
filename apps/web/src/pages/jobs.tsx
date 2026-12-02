import { confirmAction } from '../platform/confirm';
import {
  Search,
  CircleDot,
  FilePenLine,
  LoaderCircle,
  Play,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type {
  MaterialProcessingOptions,
  TaskDetail,
  TaskSummary,
  TaskStatus,
} from '@listening/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/context';
import { taskApi } from '../api/task-api';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback';
import { PageHeading } from '../components/page-heading';
import type { ShellOutlet } from '../components/shell-outlet';
import { TaskRunProgressSummary } from '../components/task-progress';
import { StudioSelect, StudioOption } from '../components/studio-select';
import { StudioSummary } from '../components/studio-summary';
import { TaskFailurePanel } from '../components/task-failure-panel';
import {
  TaskStatusIcon,
  TaskSummaryHeader,
  taskStatusLabel,
  taskTypeTitle,
} from '../components/task-summary-header';
import { useCopy, useLanguage } from '../i18n/context';
import { formatDate } from '../lib/format';
import { useTaskDetail } from '../lib/use-task-detail';
import './jobs.css';
import {
  AudioProcessingFields,
  SentenceProcessingFields,
  defaultAudioProcessingConfig,
} from '../components/material-processing-options';

type TaskBucket = 'all' | 'active' | 'failed' | 'done';

const bucketOf: Partial<Record<TaskStatus, Exclude<TaskBucket, 'all'>>> = {
  queued: 'active',
  running: 'active',
  failed: 'failed',
  succeeded: 'done',
};

const bucketOptions: Array<{ value: TaskBucket; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '进行中' },
  { value: 'failed', label: '失败' },
  { value: 'done', label: '已完成' },
];

const taskGroups: { statuses: TaskStatus[]; label: string; english: string }[] = [
  { statuses: ['running'], label: '运行中', english: 'Running' },
  { statuses: ['queued'], label: '排队中', english: 'Queued' },
  { statuses: ['failed'], label: '失败任务', english: 'Failed' },
  { statuses: ['draft', 'needs_review'], label: '待操作', english: 'Needs attention' },
  { statuses: ['succeeded'], label: '已完成', english: 'Completed' },
  { statuses: ['cancelled'], label: '已停止', english: 'Cancelled' },
];
const initialCompletedTaskCount = 8;

function isHistoryTask(task: TaskSummary) {
  return task.status === 'succeeded' || task.status === 'cancelled';
}

const taskEditableKeys: Record<string, string[]> = {
  transcribe_excerpt: ['startMs', 'endMs'],
  generate: ['materialRevisionId', 'mode', 'ratio', 'useAI', 'selector', 'difficulty'],
  process_text: [
    'materialRevisionId',
    'exerciseVersionId',
    'exerciseExpectedVersion',
    'processingOptions',
  ],
  analyze_audio: ['processingOptions'],
  align: [
    'processingOptions',
    'materialRevisionId',
    'exerciseVersionId',
    'exerciseExpectedVersion',
    'transcribe',
    'startMs',
    'endMs',
  ],
  url_import: ['url', 'kind', 'title', 'ruleId', 'audioUrl', 'transcriptUrl', 'language'],
  ocr_import: ['url', 'title', 'language', 'parseMode'],
  local_import: ['title', 'format', 'text', 'language'],
  source_refresh: ['sourceId'],
  source_import: ['sourceItemId'],
};
/** Tasks the app schedules for itself: failures can be retried, but users never stop or delete them. */
function isSystemTask(type: string): boolean {
  return type === 'derived_rebuild';
}

const removeTaskConfirmation = '删除此任务和仍保留的上传文件？已经生成的材料不会删除。';

export function JobsPage() {
  const t = useCopy();
  const api = useApi();
  const viewJobs = useOutletContext<ShellOutlet | null>()?.viewJobs;
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedTaskId = searchParams.get('task');
  const bucketParam = searchParams.get('status');
  const bucket: TaskBucket = bucketOptions.some((option) => option.value === bucketParam)
    ? (bucketParam as TaskBucket)
    : 'all';
  const reading = useRef(0);
  const requestId = useRef(0);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [clearError, setClearError] = useState('');
  const [clearing, setClearing] = useState(false);
  const [query, setQuery] = useState('');
  const [showOlderCompleted, setShowOlderCompleted] = useState(false);
  const [materialTitles, setMaterialTitles] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    api
      .listMaterials()
      .then((materials) => {
        if (active)
          setMaterialTitles(
            Object.fromEntries(materials.map((material) => [material.id, material.title])),
          );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  const counts = useMemo(() => {
    const result: Record<TaskBucket, number> = {
      all: tasks.length,
      active: 0,
      failed: 0,
      done: 0,
    };
    for (const task of tasks) {
      const taskBucket = bucketOf[task.status];
      if (taskBucket) result[taskBucket] += 1;
    }
    return result;
  }, [tasks]);

  const visibleTasks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tasks
      .filter((task) => bucket === 'all' || bucketOf[task.status] === bucket)
      .filter((task) => {
        if (!needle) return true;
        const haystack = [
          t(taskTypeTitle(task.type)),
          t(taskStatusLabel(task.status)),
          task.inputSummary.title ?? '',
          materialTitles[taskMaterialId(task) ?? ''] ?? '',
          task.stage ? t(task.stage) : '',
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(needle);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [tasks, bucket, query, materialTitles, t]);

  const displayedTasks = useMemo(() => {
    if (showOlderCompleted || query.trim()) return visibleTasks;
    let completedCount = 0;
    return visibleTasks.filter((task) => {
      if (!isHistoryTask(task)) return true;
      completedCount += 1;
      return completedCount <= initialCompletedTaskCount || task.id === selectedTaskId;
    });
  }, [query, selectedTaskId, showOlderCompleted, visibleTasks]);
  const hiddenCompletedCount =
    visibleTasks.filter(isHistoryTask).length - displayedTasks.filter(isHistoryTask).length;

  const setBucket = (value: TaskBucket) => {
    const next = new URLSearchParams(searchParams);
    if (value === 'all') next.delete('status');
    else next.set('status', value);
    setSearchParams(next, { replace: true });
  };

  const load = useCallback(
    async (afterAction = false) => {
      if (reading.current && !afterAction) return;
      const request = ++requestId.current;
      reading.current = request;
      try {
        const next = await taskApi.list();
        if (reading.current !== request) return;
        setTasks(next);
        viewJobs?.(next);
        setError('');
      } catch (reason) {
        if (reading.current === request)
          setError(reason instanceof Error ? reason.message : '任务列表暂时无法读取');
      } finally {
        if (reading.current === request) {
          reading.current = 0;
          setLoading(false);
        }
      }
    },
    [viewJobs],
  );

  useEffect(() => {
    void load();
  }, [load, selectedTaskId]);

  useEffect(() => {
    const timer = window.setInterval(() => void load(), 2400);
    return () => window.clearInterval(timer);
  }, [load]);

  const clearCompleted = async () => {
    if (!(await confirmAction(t('清除已完成的任务记录？', 'Clear completed task records?'))))
      return;
    setClearing(true);
    setClearError('');
    try {
      await taskApi.clearCompleted();
      await load(true);
    } catch (reason) {
      setClearError(reason instanceof Error ? reason.message : '清除任务失败');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="page-stack task-page">
      <PageHeading
        title={t('处理任务')}
        description={t('查看任务进度、运行记录和失败原因。')}
        actions={
          <button className="button button--outline" onClick={() => void load()}>
            <RotateCcw size={15} />
            {t('刷新')}
          </button>
        }
      />
      {error ? <ErrorState message={t(error)} onRetry={() => void load()} /> : null}
      {clearError ? (
        <p className="task-action-error" role="alert">
          {t(clearError, 'Completed tasks could not be cleared.')}
        </p>
      ) : null}
      {loading ? <LoadingState label={t('正在查看任务队列')} /> : null}
      {!loading && !tasks.length ? (
        <EmptyState
          icon={CircleDot}
          title={t('当前没有处理任务')}
          description={t('导入材料、刷新来源或生成练习后，任务状态会显示在这里。')}
          action={
            <Link className="button button--outline" to="/discover">
              {t('查找听力材料')}
            </Link>
          }
        />
      ) : null}
      {!loading && tasks.length ? (
        <div className="task-toolbar">
          <div className="task-filter" role="group" aria-label={t('按状态筛选任务')}>
            {bucketOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={
                  'task-filter__chip' +
                  (bucket === option.value ? ' is-active' : '') +
                  (option.value === 'failed' && counts.failed ? ' has-attention' : '')
                }
                aria-pressed={bucket === option.value}
                onClick={() => setBucket(option.value)}
              >
                {t(option.label)}
                <span className="task-filter__count">{counts[option.value]}</span>
              </button>
            ))}
          </div>
          <div className="search-field search-field--small task-search">
            <Search size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('搜索任务或材料标题')}
              aria-label={t('搜索处理任务')}
            />
          </div>
        </div>
      ) : null}
      {!loading && tasks.length ? (
        <div className="task-list" aria-label={t('处理任务列表')}>
          {taskGroups.map(({ statuses, label, english }) => {
            const group = displayedTasks.filter((task) => statuses.includes(task.status));
            if (!group.length) return null;
            if (statuses[0] === 'queued') {
              const now = new Date().toISOString();
              const eligibleAt = (task: TaskSummary) =>
                task.nextRunAt && task.nextRunAt > now ? task.nextRunAt : '';
              group.sort(
                (a, b) =>
                  eligibleAt(a).localeCompare(eligibleAt(b)) ||
                  a.createdAt.localeCompare(b.createdAt) ||
                  a.id.localeCompare(b.id),
              );
            }
            if (statuses[0] === 'running')
              group.sort((a, b) =>
                (a.runStartedAt ?? a.createdAt).localeCompare(b.runStartedAt ?? b.createdAt),
              );
            return (
              <section className="task-group" key={label} aria-labelledby={`tasks-${statuses[0]}`}>
                <header className="task-group-heading">
                  <h2 id={`tasks-${statuses[0]}`}>{t(label, english)}</h2>
                  {statuses.includes('succeeded') &&
                  tasks.some((task) => task.status === 'succeeded' && !isSystemTask(task.type)) ? (
                    <button
                      className="button button--outline button--small"
                      type="button"
                      onClick={() => void clearCompleted()}
                      disabled={clearing}
                    >
                      {t('清除已完成', 'Clear completed')}
                    </button>
                  ) : null}
                </header>
                {group.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    selected={task.id === selectedTaskId}
                    materialTitle={materialTitles[taskMaterialId(task) ?? '']}
                    onChanged={() => load(true)}
                    onSelect={(id) => {
                      const next = new URLSearchParams(searchParams);
                      if (selectedTaskId === id) next.delete('task');
                      else next.set('task', id);
                      setSearchParams(next, { replace: true });
                    }}
                  />
                ))}
              </section>
            );
          })}
          {!displayedTasks.length ? (
            <div className="quiet-empty task-list-empty">{t('当前筛选没有任务。')}</div>
          ) : null}
        </div>
      ) : null}
      {!loading && hiddenCompletedCount > 0 ? (
        <div className="task-history-more">
          <button
            className="button button--outline button--small"
            type="button"
            onClick={() => setShowOlderCompleted(true)}
          >
            {t('显示其余 {0} 项已结束任务', 'Show {0} more finished tasks', [hiddenCompletedCount])}
          </button>
        </div>
      ) : null}
      {!loading && showOlderCompleted && !query.trim() && visibleTasks.some(isHistoryTask) ? (
        <div className="task-history-more">
          <button
            className="button button--quiet button--small"
            type="button"
            onClick={() => setShowOlderCompleted(false)}
          >
            {t('收起较早的已结束任务')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function TaskRow({
  task,
  selected,
  materialTitle,
  onChanged,
  onSelect,
}: {
  task: TaskSummary;
  selected: boolean;
  materialTitle?: string;
  onChanged: () => Promise<void>;
  onSelect: (id: string) => void;
}) {
  const t = useCopy();
  const [actionError, setActionError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const active = task.status === 'running' || task.status === 'queued';
  const detailResource = useTaskDetail(task, {
    enabled: selected,
    version: active
      ? JSON.stringify(['active', task.runId, task.inputVersion, task.historyCount])
      : task.updatedAt,
  });
  const detail = detailResource.state.status === 'loaded' ? detailResource.state.detail : null;
  const detailError = detailResource.state.status === 'error' ? detailResource.state.message : '';
  const detailLoading = detailResource.state.status === 'loading';

  const reload = async () => {
    await onChanged();
    detailResource.retry();
  };

  const detailIsCurrent =
    detail?.id === task.id && (active || detail.updatedAt === task.updatedAt) && !detailLoading;
  if (selected && detailIsCurrent) {
    return (
      <TaskDetailsRow
        task={detail}
        summary={task}
        selected
        materialTitle={materialTitle}
        onChanged={reload}
        onCollapse={() => onSelect(task.id)}
      />
    );
  }

  const retryDetail = detailResource.retry;
  const runSummaryAction = async (operation: () => Promise<unknown>) => {
    setActionBusy(true);
    setActionError('');
    try {
      await operation();
      await onChanged();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : '任务操作失败');
    } finally {
      setActionBusy(false);
    }
  };
  const remove = async () => {
    if (!(await confirmAction(removeTaskConfirmation))) return;
    void runSummaryAction(() => taskApi.remove(task.id));
  };

  const output = task.outputSummary?.fields;
  const materialId = text(output?.materialId) ?? task.inputSummary.materialId;
  const revisionId = text(output?.revisionId);
  const exerciseVersionId = text(output?.exerciseVersionId);
  const sourceId = text(output?.sourceId);
  const sourceCount = output?.count;

  return (
    <article
      className={'task-row task-row--' + task.status + (selected ? ' task-row--selected' : '')}
      data-task-id={task.id}
    >
      <TaskStatusIcon status={task.status} />
      <div className="task-main">
        <TaskSummaryHeader task={task} materialTitle={materialTitle} />
        {materialId && exerciseVersionId && ['succeeded', 'needs_review'].includes(task.status) ? (
          <Link
            className="task-result-link"
            to={
              '/materials/' + materialId + '/edit?exercise=' + encodeURIComponent(exerciseVersionId)
            }
          >
            {t('校对练习')}
          </Link>
        ) : materialId && ['succeeded', 'needs_review'].includes(task.status) ? (
          <Link
            className="task-result-link"
            to={taskMaterialPath(materialId, task.status, revisionId)}
          >
            {t('打开材料')}
          </Link>
        ) : null}
        {task.type === 'source_refresh' && task.status === 'succeeded' && sourceId ? (
          <div className="task-source-result">
            <span>
              {t('已更新 ')}
              {typeof sourceCount === 'number' ? sourceCount : t('若干')}
              {t(' 个候选')}
            </span>
            <Link
              className="task-result-link"
              to={'/discover?source=' + encodeURIComponent(sourceId)}
            >
              {t('查看候选材料')}
            </Link>
          </div>
        ) : null}
        {detailError ? (
          <div className="task-action-error" role="alert">
            <p>{t('详情未能加载：{0}', undefined, [t(detailError)])}</p>
            <button className="button button--outline button--small" onClick={retryDetail}>
              {t('重试读取')}
            </button>
          </div>
        ) : null}
        {actionError ? (
          <p className="task-action-error" role="alert">
            {t(actionError)}
          </p>
        ) : null}
        {selected && detailLoading ? <p role="status">{t('正在读取任务详情…')}</p> : null}
      </div>
      <div className="task-actions">
        {task.status === 'draft' ? (
          <button
            className="button button--outline button--small"
            type="button"
            data-tooltip={t('开始任务')}
            onClick={() => void runSummaryAction(() => taskApi.start(task.id))}
            disabled={actionBusy}
          >
            <Play size={14} />
            {t('开始')}
          </button>
        ) : null}
        {active && !isSystemTask(task.type) ? (
          <button
            className="icon-button"
            type="button"
            data-tooltip={t('停止任务')}
            aria-label={t('停止任务')}
            onClick={() => void runSummaryAction(() => taskApi.stop(task.id))}
            disabled={actionBusy}
          >
            <X size={16} />
          </button>
        ) : null}
        {['failed', 'cancelled'].includes(task.status) ? (
          <button
            className="icon-button"
            type="button"
            data-tooltip={t('从原检查点重试')}
            aria-label={t('从原检查点重试')}
            onClick={() => void runSummaryAction(() => taskApi.retry(task.id))}
            disabled={actionBusy}
          >
            <RotateCcw size={16} />
          </button>
        ) : null}
        {isSystemTask(task.type) ? null : (
          <button
            className="icon-button task-delete"
            type="button"
            data-tooltip={t('删除任务')}
            aria-label={t('删除任务')}
            onClick={remove}
            disabled={actionBusy}
          >
            <Trash2 size={16} />
          </button>
        )}
        <button
          className="button button--outline button--small"
          type="button"
          onClick={() => onSelect(task.id)}
          aria-expanded={selected}
        >
          {selected
            ? t('收起详情')
            : task.status === 'failed'
              ? t('查看报错详情', 'View error details')
              : t('查看详情')}
        </button>
      </div>
    </article>
  );
}

function TaskDetailsRow({
  task,
  summary,
  selected,
  materialTitle,
  onChanged,
  onCollapse,
}: {
  task: TaskDetail;
  summary: TaskSummary;
  selected: boolean;
  materialTitle?: string;
  onChanged: () => Promise<void>;
  onCollapse: () => void;
}) {
  const { t, locale } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, unknown>>(task.input ?? {});
  const [message, setMessage] = useState('');
  const running = summary.status === 'running' || summary.status === 'queued';
  const editable =
    ['draft', 'failed', 'cancelled', 'succeeded', 'needs_review'].includes(summary.status) &&
    task.type in taskEditableKeys;

  useEffect(() => {
    if (!editing) setDraft(task.input ?? {});
  }, [task.input, editing]);

  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setMessage('');
    try {
      await operation();
      setEditing(false);
      await onChanged();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : '任务操作失败');
    } finally {
      setBusy(false);
    }
  };

  const setValue = (key: string, value: unknown) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const start = () => run(() => taskApi.start(task.id));
  const stop = () => run(() => taskApi.stop(task.id));
  const retry = () => run(() => taskApi.retry(task.id));
  const remove = async () => {
    if (!(await confirmAction(removeTaskConfirmation))) return;
    void run(() => taskApi.remove(task.id));
  };

  const editChanged = () =>
    JSON.stringify(editableInput(task.type, draft)) !==
    JSON.stringify(editableInput(task.type, task.input));
  const saveDraft = () => {
    void run(async () => {
      if (editChanged())
        await taskApi.updateInput(task.id, editableInput(task.type, draft), summary.inputVersion);
    });
  };
  const saveDraftAndStart = () => {
    const changed =
      JSON.stringify(editableInput(task.type, draft)) !==
      JSON.stringify(editableInput(task.type, task.input));
    if (summary.status === 'draft') {
      void run(async () => {
        if (changed)
          await taskApi.updateInput(task.id, editableInput(task.type, draft), summary.inputVersion);
        await taskApi.start(task.id);
      });
    } else {
      void run(() =>
        taskApi.restart(task.id, editableInput(task.type, draft), summary.inputVersion),
      );
    }
  };

  const output = asObject(task.output);
  const materialId = text(output.materialId) ?? summary.inputSummary.materialId;
  const exerciseVersionId = text(output.exerciseVersionId);
  const sourceId = text(output.sourceId) ?? summary.inputSummary.sourceId;
  const stats = asObject(output.stats);
  const processing = asObject(output.processing);
  const videoCaptionKind = text(output.videoCaptionKind);
  const videoLanguage = text(output.videoLanguage);
  const videoCaptionProbe = asObject(output.videoCaptionProbe);
  const captionInventory = Array.isArray(videoCaptionProbe.inventory)
    ? videoCaptionProbe.inventory
    : [];
  const warnings = Array.isArray(output.warnings)
    ? output.warnings
        .map((warning: unknown) =>
          typeof warning === 'string' ? warning : text(asObject(warning).message),
        )
        .filter((warning: string | undefined): warning is string => Boolean(warning))
    : [];

  return (
    <article
      className={'task-row task-row--' + summary.status + (selected ? ' task-row--selected' : '')}
      data-task-id={task.id}
    >
      <TaskStatusIcon status={summary.status} />
      <div className="task-main">
        <TaskSummaryHeader task={summary} materialTitle={materialTitle} />
        {summary.status === 'failed' ? (
          <TaskFailurePanel
            task={task}
            summary={summary}
            materialTitle={materialTitle}
            busy={busy}
            onRetry={() => void retry()}
          />
        ) : null}
        {videoCaptionKind && videoLanguage ? (
          <p className="task-video-caption">
            {t('已导入 {0} 字幕 · ', undefined, [videoLanguage])}
            {videoCaptionKind === 'automatic' ? t('自动字幕') : t('人工字幕')}
          </p>
        ) : null}
        {!videoCaptionKind && typeof videoCaptionProbe.diagnostic === 'string' ? (
          <div className="task-video-caption task-video-caption--missing">
            <p>{t('未导入字幕：{0}', undefined, [t(videoCaptionProbe.diagnostic)])}</p>
            {captionInventory.length ? (
              <ul>
                {captionInventory.map((track: any, index: number) => (
                  <li key={index}>
                    {t('{0}（{1}） · ', '{0} ({1}) · ', [
                      text(track.language) ?? t('未知语言'),
                      text(track.trackLanguage) ?? t('未知轨道'),
                    ])}
                    {track.kind === 'automatic' ? t('自动字幕') : t('人工字幕')}
                    {track.usable === false ? t(' · 格式暂不支持') : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {typeof stats.blankCount === 'number' && typeof stats.hiddenWordCount === 'number' ? (
          <p>
            {t('已生成 {0} 个空，隐藏 {1} 个词。', undefined, [
              stats.blankCount,
              stats.hiddenWordCount,
            ])}
          </p>
        ) : null}
        {typeof processing.metadataCount === 'number' &&
        typeof processing.bodySegmentCount === 'number' ? (
          <p className="task-processing-result">
            {t('已提取 {0} 条元数据，正文 {1} 段。', undefined, [
              processing.metadataCount,
              processing.bodySegmentCount,
            ])}
          </p>
        ) : null}
        {task.type === 'source_refresh' && summary.status === 'succeeded' && sourceId ? (
          <div className="task-source-result">
            <span>
              {t('已更新 ')}
              {typeof output.count === 'number' ? output.count : t('若干')}
              {t(' 个候选')}
            </span>
            <Link
              className="task-result-link"
              to={'/discover?source=' + encodeURIComponent(sourceId)}
            >
              {t('查看候选材料')}
            </Link>
          </div>
        ) : null}
        {warnings.map((warning: string, index: number) => (
          <p className="task-review-note" key={index}>
            {t('提示：{0}', undefined, [t(warning)])}
          </p>
        ))}
        {(['inference', 'alignmentInference'] as const).map((key) => {
          const inference = asObject(output[key]);
          const provider = text(inference.executionProvider);
          const device = text(inference.actualDevice);
          if (!provider || !device) return null;
          return (
            <p className="task-review-note" key={key}>
              {key === 'alignmentInference'
                ? t('对齐后端', 'Alignment backend')
                : t('推理后端', 'Inference backend')}
              {' · '}
              {t(provider)}
              {' · '}
              {t(device)}
              {text(inference.fallbackReason) ? (
                <>
                  {' '}
                  · {t('已回退', 'Fallback used')}
                  {' · '}
                  {t(text(inference.fallbackReason)!)}
                </>
              ) : null}
            </p>
          );
        })}
        {materialId &&
        !exerciseVersionId &&
        task.type !== 'align' &&
        ['succeeded', 'needs_review'].includes(summary.status) ? (
          <Link
            className="task-result-link"
            to={taskMaterialPath(materialId, summary.status, text(output.revisionId))}
          >
            {t('打开材料')}
          </Link>
        ) : null}
        {materialId &&
        exerciseVersionId &&
        ['succeeded', 'needs_review'].includes(summary.status) ? (
          <Link
            className="task-result-link"
            to={'/materials/' + materialId + '/edit?exercise=' + exerciseVersionId}
          >
            {t('校对练习')}
          </Link>
        ) : null}
        {materialId &&
        !exerciseVersionId &&
        ['align', 'process_text'].includes(task.type) &&
        ['succeeded', 'needs_review'].includes(summary.status) ? (
          <Link
            className="task-result-link"
            to={
              '/materials/' +
              materialId +
              '/edit' +
              (text(output.revisionId)
                ? '?revision=' + encodeURIComponent(text(output.revisionId)!)
                : '')
            }
          >
            {task.type === 'process_text' ? t('校对清洗结果') : t('校对时间轴')}
          </Link>
        ) : null}
        {task.type === 'transcribe_excerpt' && text(output.text) ? (
          <details className="task-history">
            <StudioSummary>
              {t('识别文字 · ')}
              {text(output.model) || t('语音模型')}
            </StudioSummary>
            <p className="task-review-note">
              {t('识别任务只生成候选文字，文稿以校对页确认保存的内容为准。')}
            </p>
            <p>{text(output.text)}</p>
          </details>
        ) : null}
        {task.history.length ? (
          <details className="task-history">
            <StudioSummary>
              {t('运行记录（{0}）', 'Run history ({0})', [task.history.length])}
            </StudioSummary>
            <ol>
              {task.history
                .slice()
                .reverse()
                .map((run) => (
                  <li key={run.runId}>
                    <div className="task-history-title">
                      <strong>
                        {t('第 {0} 次 · {1}', 'Run {0} · {1}', [
                          run.attempt,
                          t(taskStatusLabel(run.status)),
                        ])}
                      </strong>
                      <time>
                        {formatDate(
                          run.startedAt,
                          {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          },
                          locale,
                        )}
                      </time>
                    </div>
                    <span>{t(run.stage)}</span>
                    {run.error ? <p className="task-history-error">{t(run.error)}</p> : null}
                    {run.progress ? <TaskRunProgressSummary progress={run.progress} /> : null}
                  </li>
                ))}
            </ol>
          </details>
        ) : null}
        {editing ? (
          <div className="task-editor">
            <TaskInputEditor task={task} value={draft} setValue={setValue} />
            {task.type === 'local_import' ? (
              ['running', 'queued'].includes(summary.status) ? (
                <p className="task-editor-note">{t('停止任务后才能更换已上传文件。')}</p>
              ) : (
                <Link
                  className="task-replace-link"
                  to={'/materials/import?task=' + encodeURIComponent(task.id)}
                >
                  {t('更换上传文件')}
                </Link>
              )
            ) : null}
            <div className="task-editor-actions">
              <button
                className="button button--outline button--small"
                onClick={() => setEditing(false)}
                disabled={busy}
              >
                {t('取消')}
              </button>
              {summary.status === 'draft' ? (
                <button
                  className="button button--outline button--small"
                  onClick={saveDraft}
                  disabled={busy}
                >
                  {busy ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}
                  {t('保存参数')}
                </button>
              ) : null}
              <button
                className="button button--primary button--small"
                onClick={saveDraftAndStart}
                disabled={busy}
              >
                {busy ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}
                {summary.status === 'draft' ? t('保存并开始') : t('保存并重新开始')}
              </button>
            </div>
          </div>
        ) : null}
        {message ? (
          <p className="task-action-error" role="alert">
            {t(message)}
          </p>
        ) : null}
      </div>
      <div className="task-actions">
        <button
          className="icon-button"
          data-tooltip={t('收起详情')}
          aria-label={t('收起详情')}
          onClick={onCollapse}
        >
          <X size={16} />
        </button>
        {summary.status === 'draft' ? (
          <button
            className="button button--outline button--small"
            data-tooltip={t('开始任务')}
            onClick={() => void start()}
            disabled={busy}
          >
            <Play size={14} />
            {t('开始')}
          </button>
        ) : null}
        {running && !isSystemTask(task.type) ? (
          <button
            className="button button--outline button--small"
            data-tooltip={t('停止任务')}
            onClick={() => void stop()}
            disabled={busy}
          >
            <X size={14} />
            {t('停止')}
          </button>
        ) : null}
        {summary.status === 'cancelled' ? (
          <button
            className="icon-button"
            data-tooltip={t('从原检查点重试')}
            aria-label={t('从原检查点重试')}
            onClick={() => void retry()}
            disabled={busy}
          >
            <RotateCcw size={16} />
          </button>
        ) : null}
        {editable ? (
          <button
            className="icon-button"
            data-tooltip={t('修改参数')}
            aria-label={t('修改参数')}
            onClick={() => setEditing((value) => !value)}
            disabled={busy}
          >
            <FilePenLine size={16} />
          </button>
        ) : null}
        {isSystemTask(task.type) ? null : (
          <button
            className="icon-button task-delete"
            data-tooltip={t('删除任务')}
            aria-label={t('删除任务')}
            onClick={remove}
            disabled={busy}
          >
            <Trash2 size={16} />
          </button>
        )}
      </div>
    </article>
  );
}

function TaskInputEditor(props: {
  task: TaskDetail;
  value: Record<string, unknown>;
  setValue: (key: string, value: unknown) => void;
}) {
  const t = useCopy();
  const [advanced, setAdvanced] = useState(false);
  return (
    <>
      <TaskInputFields {...props} />
      <button
        className="task-advanced-toggle"
        type="button"
        onClick={() => setAdvanced((current) => !current)}
      >
        {advanced ? t('关闭高级 JSON 参数') : t('高级 JSON 参数')}
      </button>
      {advanced ? (
        <AdvancedInputEditor
          value={editableInput(props.task.type, props.value)}
          setValue={props.setValue}
        />
      ) : null}
    </>
  );
}

function TaskInputFields({
  task,
  value,
  setValue,
}: {
  task: TaskDetail;
  value: Record<string, unknown>;
  setValue: (key: string, value: unknown) => void;
}) {
  const t = useCopy();
  const field = (key: string, label: string, type: 'text' | 'url' | 'number' = 'text') => (
    <label className="task-field" key={key}>
      <span>{t(label)}</span>
      <input
        type={type}
        value={value[key] == null ? '' : String(value[key])}
        onChange={(event) =>
          setValue(key, type === 'number' ? Number(event.target.value) : event.target.value)
        }
      />
    </label>
  );
  const toggle = (key: string, label: string) => (
    <label className="task-toggle" key={key}>
      <input
        type="checkbox"
        checked={Boolean(value[key])}
        onChange={(event) => setValue(key, event.target.checked)}
      />
      <span>{t(label)}</span>
    </label>
  );
  const dropdown = (key: string, label: string, options: Array<[string, string]>) => (
    <label className="task-field" key={key}>
      <span>{t(label)}</span>
      <StudioSelect
        value={String(value[key] ?? options[0][0])}
        onValueChange={(value) => setValue(key, value)}
        aria-label={t(label)}
      >
        {options.map(([option, title]) => (
          <StudioOption key={option} value={option}>
            {t(title)}
          </StudioOption>
        ))}
      </StudioSelect>
    </label>
  );

  if (task.type === 'url_import')
    return (
      <div className="task-fields">
        {field('url', '来源网址', 'url')}
        {dropdown('kind', '导入类型', [
          ['auto', '自动识别'],
          ['web', '网页正文'],
          ['audio', '音频'],
          ['video', '视频'],
        ])}
        {field('title', '材料标题')}
        {field('language', '语言')}
        {field('ruleId', '解析规则 ID')}
        {field('audioUrl', '音频网址', 'url')}
        {field('transcriptUrl', '字幕网址', 'url')}
      </div>
    );
  if (task.type === 'ocr_import')
    return (
      <div className="task-fields">
        {field('url', '文档网址', 'url')}
        {field('title', '材料标题')}
        {field('language', '语言')}
        {dropdown('parseMode', '文档解析方式', [
          ['auto', '使用服务默认方式'],
          ['vlm', 'MinerU VLM · 结构化解析'],
          ['ocr', 'OCR / Pipeline · 文字识别'],
        ])}
      </div>
    );
  if (task.type === 'local_import')
    return (
      <div className="task-fields task-fields--wide">
        {field('title', '材料标题')}
        {dropdown('format', '文字格式', [
          ['auto', '自动识别'],
          ['text', '纯文本'],
          ['srt', 'SRT 字幕'],
          ['vtt', 'WebVTT 字幕'],
          ['html', 'HTML'],
          ['pdf', 'PDF'],
          ['epub', 'EPUB'],
        ])}
        {field('language', '语言')}
        <label className="task-field task-field--full">
          <span>{t('文字内容')}</span>
          <textarea
            rows={5}
            value={String(value.text ?? '')}
            onChange={(event) => setValue('text', event.target.value)}
          />
        </label>
        <p className="task-editor-note task-field--full">
          {t('已上传文件：{0}', undefined, [
            String(
              value.mediaName ??
                value.documentName ??
                (value.hasMediaUpload || value.hasDocumentUpload ? '文件已保存' : '无'),
            ),
          ])}
        </p>
      </div>
    );
  if (task.type === 'generate')
    return (
      <div className="task-fields">
        {field('materialRevisionId', '原文版本 ID')}
        {dropdown('mode', '练习模式', [
          ['comprehensive', '综合'],
          ['vocabulary', '词汇'],
          ['listening_discrimination', '听辨'],
          ['manual', '手动'],
        ])}
        {field('ratio', '挖空比例', 'number')}
        {toggle('useAI', '使用 AI 生成候选')}
        {dropdown('selector', '本地挖空方法', [
          ['rules', '常规规则'],
          ['evidence', '按听力难点（试用）'],
        ])}
        {value.selector === 'evidence'
          ? dropdown('difficulty', '难度', [
              // Old tasks keep their fixed tier when re-run; new ones follow the learner level.
              ['auto', '自动（按当前水平）'],
              ['medium', '适中'],
              ['easy', '轻松'],
              ['hard', '挑战'],
            ])
          : null}
        <p>
          {t(
            '按听力难点挖空不能和 AI 同时使用。挖空仅使用已校对文稿。转写、切分和音频定位请在材料的第一阶段完成。',
          )}
        </p>
      </div>
    );
  if (['process_text', 'align', 'analyze_audio'].includes(task.type)) {
    const supplied = value.processingOptions;
    const options: MaterialProcessingOptions =
      supplied && typeof supplied === 'object'
        ? (supplied as MaterialProcessingOptions)
        : { splitOnCommas: true, maxSentenceWords: 25, audio: defaultAudioProcessingConfig };
    return (
      <div className="task-fields task-fields--wide">
        {task.type !== 'analyze_audio' ? field('materialRevisionId', '原文版本 ID') : null}
        <div className="task-field--full">
          {task.type !== 'analyze_audio' ? (
            <SentenceProcessingFields
              value={options}
              onChange={(next) => setValue('processingOptions', next)}
            />
          ) : null}
          {task.type !== 'process_text' ? (
            <AudioProcessingFields
              value={options.audio ?? defaultAudioProcessingConfig}
              onChange={(audio) => setValue('processingOptions', { ...options, audio })}
            />
          ) : null}
        </div>
        {task.type === 'align' ? (
          <>
            {field('exerciseVersionId', '练习版本 ID')}
            {toggle('transcribe', '自动转写音频')}
            {field('startMs', '开始位置（毫秒）', 'number')}
            {field('endMs', '结束位置（毫秒）', 'number')}
          </>
        ) : null}
        <p className="task-editor-note task-field--full">
          {t(
            '修改参数后重新开始，只影响这次处理；直接重试会复用原任务配置。开场内容清洗规则在设置中维护。',
          )}
        </p>
      </div>
    );
  }
  if (task.type === 'source_refresh')
    return <div className="task-fields">{field('sourceId', '来源 ID')}</div>;
  if (task.type === 'transcribe_excerpt')
    return (
      <div className="task-fields">
        {field('startMs', '识别开始位置（毫秒）', 'number')}
        {field('endMs', '识别结束位置（毫秒）', 'number')}
      </div>
    );
  if (task.type === 'source_import')
    return <div className="task-fields">{field('sourceItemId', '来源材料 ID')}</div>;
  return <AdvancedInputEditor value={value} setValue={setValue} />;
}

function AdvancedInputEditor({
  value,
  setValue,
}: {
  value: Record<string, unknown>;
  setValue: (key: string, value: unknown) => void;
}) {
  const t = useCopy();
  const [json, setJson] = useState(() => JSON.stringify(value, null, 2));
  const [valid, setValid] = useState(true);
  return (
    <label className="task-field task-field--full">
      <span>{t('高级参数（JSON）')}</span>
      <textarea
        rows={7}
        spellCheck={false}
        value={json}
        onChange={(event) => {
          setJson(event.target.value);
          try {
            const next = JSON.parse(event.target.value) as Record<string, unknown>;
            if (!next || Array.isArray(next) || typeof next !== 'object') throw new Error();
            const keys = new Set([...Object.keys(value), ...Object.keys(next)]);
            for (const key of keys) setValue(key, next[key]);
            setValid(true);
          } catch {
            setValid(false);
          }
        }}
      />
      {!valid ? (
        <small role="alert">{t('JSON 格式有误。')}</small>
      ) : (
        <small>{t('上传文件引用等内部字段由服务器保护，不能通过此处替换。')}</small>
      )}
    </label>
  );
}

function editableInput(type: string, input: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of taskEditableKeys[type] ?? []) if (key in input) result[key] = input[key];
  return result;
}

function asObject(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function taskMaterialPath(materialId: string, status: TaskSummary['status'], revisionId?: string) {
  const path = '/materials/' + encodeURIComponent(materialId);
  if (status !== 'needs_review') return path;
  const search = new URLSearchParams({ step: 'transcript' });
  if (revisionId) search.set('revision', revisionId);
  return `${path}/edit?${search}`;
}

function taskMaterialId(task: TaskSummary) {
  return text(task.outputSummary?.fields?.materialId) ?? task.inputSummary.materialId;
}
