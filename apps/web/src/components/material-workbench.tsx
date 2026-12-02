import { StudioSummary } from './studio-summary';
import { useCopy } from '../i18n/context';
import { useLanguage } from '../i18n/context';
import type { Locale } from '../i18n/messages';
import { AlertCircle, ArrowRight, Check, Clock3, LoaderCircle, RotateCcw } from 'lucide-react';
import type { MaterialDetail, TaskSummary, TaskStatus } from '@listening/contracts';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { taskApi } from '../api/task-api';
import { formatDuration } from '../lib/format';
import './material-workbench.css';
import { PreviewDialog } from './preview-dialog';
import { TaskProgressPanel } from './task-progress';
import { useMaterialTasks } from '../features/transcript-workspace/use-task';

const taskStatusLabel: Record<TaskStatus, string> = {
  draft: '待开始',
  queued: '排队中',
  running: '处理中',
  succeeded: '已完成',
  failed: '失败',
  needs_review: '待校对',
  cancelled: '已停止',
};

const trackedTaskTypes = new Set([
  'generate',
  'align',
  'process_text',
  'analyze_audio',
  'transcribe_excerpt',
]);
const activeStatuses = new Set<TaskStatus>(['queued', 'running']);
const settledStatuses = new Set<TaskStatus>(['succeeded', 'needs_review']);
const transcriptPageSize = 12;

function taskTitle(task: TaskSummary) {
  if (task.type === 'generate') return '自动挖空';
  if (task.type === 'align' && task.inputSummary.transcribe) return 'AI 音频转文字与时间匹配';
  if (task.type === 'align') return '音频转写与时间定位';
  if (task.type === 'transcribe_excerpt') return '所选音频语音识别';
  if (task.type === 'process_text') return '原文清洗与分段';
  if (task.type === 'analyze_audio') return '长静音检测';
  return '材料处理';
}

function taskBelongsToMaterial(task: TaskSummary, materialId: string) {
  if (!trackedTaskTypes.has(task.type)) return false;
  return (
    task.inputSummary.materialId === materialId ||
    task.outputSummary?.fields?.materialId === materialId
  );
}

function taskTime(task: TaskSummary, locale: Locale) {
  return new Date(task.updatedAt).toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isActive(task: TaskSummary) {
  return activeStatuses.has(task.status);
}

export function MaterialWorkbench({
  detail,
  submittedGenerationTaskId,
  onGenerationTaskObserved,
  onTaskSettled,
  onActiveGenerationChange,
  onTaskQueueReady,
  generationFirst,
  inlineTranscript = false,
  children,
  onEditSegment,
  editingExerciseId,
}: {
  detail: MaterialDetail;
  submittedGenerationTaskId: string;
  onGenerationTaskObserved: (task: TaskSummary) => void;
  onTaskSettled: (task: TaskSummary) => void;
  onActiveGenerationChange: (active: boolean) => void;
  onTaskQueueReady: (ready: boolean) => void;
  generationFirst: boolean;
  inlineTranscript?: boolean;
  children: ReactNode;
  onEditSegment?: (segmentId: string) => void;
  editingExerciseId?: string;
}) {
  const { locale, t } = useLanguage();
  const { material, revision, segments } = detail;
  const [previewOpen, setPreviewOpen] = useState(false);
  const [showAllSegments, setShowAllSegments] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [retryingTaskId, setRetryingTaskId] = useState('');
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});
  const taskList = useMaterialTasks(material.id);
  const { tasks: materialTasks, loading: taskLoading, error: taskError } = taskList;
  const tasks = materialTasks.filter((task) => taskBelongsToMaterial(task, material.id));
  const previousStatuses = useRef<Map<string, TaskStatus> | null>(null);
  const settledTaskIds = useRef(new Set<string>());
  const observedTaskIds = useRef(new Set<string>());

  const bodySegments = segments.filter((segment) => !segment.metadata);
  const metadataSegments = segments.filter((segment) => Boolean(segment.metadata));
  const visibleSegments =
    inlineTranscript || showAllSegments ? bodySegments : bodySegments.slice(0, transcriptPageSize);
  const alignedCount = bodySegments.filter(
    (segment) =>
      !segment.excludedFromExercises &&
      segment.timeStartMs != null &&
      segment.timeEndMs != null &&
      segment.timeEndMs > segment.timeStartMs &&
      ['aligned', 'manual'].includes(segment.alignmentStatus),
  ).length;

  const loadTasks = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        await taskList.refresh();
      } finally {
        if (manual) setRefreshing(false);
      }
    },
    [taskList.refresh],
  );

  useEffect(() => {
    setShowAllSegments(false);
    previousStatuses.current = null;
    settledTaskIds.current.clear();
    observedTaskIds.current.clear();
    void loadTasks();
  }, [material.id, revision?.id, loadTasks]);

  useEffect(() => {
    if (submittedGenerationTaskId) void loadTasks();
  }, [submittedGenerationTaskId, loadTasks]);

  useEffect(() => {
    const previous = previousStatuses.current;
    if (previous) {
      for (const task of tasks) {
        if (
          previous.has(task.id) &&
          activeStatuses.has(previous.get(task.id)!) &&
          !isActive(task) &&
          settledStatuses.has(task.status) &&
          !settledTaskIds.current.has(task.id)
        ) {
          settledTaskIds.current.add(task.id);
          onTaskSettled(task);
        }
      }
    }
    previousStatuses.current = new Map(tasks.map((task) => [task.id, task.status]));
  }, [tasks, onTaskSettled]);

  useEffect(() => {
    if (!submittedGenerationTaskId) return;
    const task = tasks.find((entry) => entry.id === submittedGenerationTaskId);
    if (!task || observedTaskIds.current.has(task.id)) return;
    observedTaskIds.current.add(task.id);
    onGenerationTaskObserved(task);
    if (settledStatuses.has(task.status) && !settledTaskIds.current.has(task.id)) {
      settledTaskIds.current.add(task.id);
      onTaskSettled(task);
    }
  }, [submittedGenerationTaskId, tasks, onGenerationTaskObserved, onTaskSettled]);

  const hasActiveGeneration = tasks.some((task) => task.type === 'generate' && isActive(task));
  useEffect(() => {
    onActiveGenerationChange(hasActiveGeneration);
  }, [hasActiveGeneration, onActiveGenerationChange]);

  useEffect(() => {
    onTaskQueueReady(!taskLoading && !taskError);
  }, [onTaskQueueReady, taskError, taskLoading]);

  const hasActiveTasks = tasks.some(isActive);
  async function retryTask(taskId: string) {
    setRetryingTaskId(taskId);
    setRetryErrors((current) => ({ ...current, [taskId]: '' }));
    try {
      await taskApi.retry(taskId);
      await loadTasks();
    } catch (reason) {
      setRetryErrors((current) => ({
        ...current,
        [taskId]: reason instanceof Error ? reason.message : '重试任务失败',
      }));
    } finally {
      setRetryingTaskId('');
    }
  }

  const transcript =
    (inlineTranscript || previewOpen) &&
    (revision ? (
      <div
        className="transcript-preview material-workbench__transcript"
        data-inline={inlineTranscript || undefined}
      >
        {visibleSegments.map((segment) => {
          const timed =
            segment.timeStartMs != null &&
            segment.timeEndMs != null &&
            segment.timeEndMs > segment.timeStartMs;
          const aligned = timed && ['aligned', 'manual'].includes(segment.alignmentStatus);
          const timeLabel = timed
            ? `${formatDuration(segment.timeStartMs!)}–${formatDuration(segment.timeEndMs!)}`
            : inlineTranscript
              ? String(segment.ordinal + 1)
              : '待定位';
          return (
            <article className="transcript-line" key={segment.id}>
              <span className="transcript-time">{t(timeLabel)}</span>
              <p>{segment.text}</p>
              <span
                className={
                  'material-workbench__segment-state' +
                  (segment.excludedFromExercises
                    ? ' is-excluded'
                    : aligned
                      ? ' is-aligned'
                      : ' is-pending')
                }
              >
                {segment.excludedFromExercises
                  ? t('已排除')
                  : aligned
                    ? t('已定位')
                    : timed
                      ? t('待确认')
                      : t('待定位')}
              </span>
              {onEditSegment ? (
                <button
                  type="button"
                  className="material-workbench__edit-segment"
                  aria-label={t('定位并修改第 {0} 句', undefined, [segment.ordinal + 1])}
                  onClick={() => onEditSegment(segment.id)}
                >
                  {t('修改')}
                </button>
              ) : null}
            </article>
          );
        })}
        {!bodySegments.length ? (
          <p className="transcript-empty">{t('当前版本没有可练习的正文片段。')}</p>
        ) : null}
        {!inlineTranscript && bodySegments.length > transcriptPageSize ? (
          <button
            type="button"
            className="show-more material-workbench__expand"
            onClick={() => setShowAllSegments((expanded) => !expanded)}
            aria-expanded={showAllSegments}
          >
            {showAllSegments
              ? t('收起原文片段')
              : t('展开全部 {0} 段', undefined, [bodySegments.length])}
            <ArrowRight size={14} />
          </button>
        ) : null}
      </div>
    ) : (
      <div className="notice notice--neutral">
        {t('尚未添加配套文字。可在下方工具区补充原文或导入字幕。')}
      </div>
    ));

  return (
    <section className="material-workbench" aria-labelledby="material-workbench-title">
      <div className="section-heading material-workbench__heading">
        <div>
          <h2 id="material-workbench-title">{t('原文与时间片段')}</h2>
        </div>
        {inlineTranscript ? null : (
          <button
            className="button button--outline button--small"
            type="button"
            onClick={() => setPreviewOpen(true)}
          >
            {t('预览原文与时间')}
          </button>
        )}
      </div>

      <div className="material-workbench__summary">
        <span>
          <strong>
            {revision ? t('第 {0} 版', undefined, [revision.revisionNumber]) : t('尚无文字版本')}
          </strong>
          <small>{revision ? t(statusName(revision.status)) : t('添加原文后会生成版本')}</small>
        </span>
        <span>
          <strong>{t('{0}/{1} 段已定位', undefined, [alignedCount, bodySegments.length])}</strong>
          <small>
            {t('正文 {0} 段 · 元数据 {1} 条', undefined, [
              bodySegments.length,
              metadataSegments.length,
            ])}
          </small>
        </span>
        <span>
          <strong>
            {material.durationMs ? formatDuration(material.durationMs) : t('时长待补')}
          </strong>
          <small>{t('音频总长')}</small>
        </span>
      </div>

      {metadataSegments.length ? (
        <details className="material-metadata-disclosure">
          <StudioSummary>
            {t('材料元数据 · {0} 条（不参与挖空）', undefined, [metadataSegments.length])}
          </StudioSummary>
          <dl>
            {metadataSegments.map((segment) => (
              <div key={segment.id}>
                <dt>{segment.metadata!.key}</dt>
                <dd>{segment.metadata!.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}

      {generationFirst ? children : null}

      {inlineTranscript ? transcript : null}
      {!inlineTranscript && previewOpen ? (
        <PreviewDialog title={t('原文与时间预览')} onClose={() => setPreviewOpen(false)}>
          <Link
            className="button button--outline button--small"
            to={
              '/materials/' +
              material.id +
              '/edit?step=transcript' +
              (revision ? '&revision=' + encodeURIComponent(revision.id) : '') +
              (editingExerciseId ? '&exercise=' + encodeURIComponent(editingExerciseId) : '')
            }
          >
            {t('编辑原文与定位')}
          </Link>
          {transcript}
        </PreviewDialog>
      ) : null}
      <details className="material-task-disclosure">
        <StudioSummary>
          {t('处理任务 · {0} 项', undefined, [tasks.length])}
          {hasActiveTasks ? t(' · 正在处理') : ''}
        </StudioSummary>

        <section className="material-task-queue" aria-label={t('当前材料处理任务')}>
          <div className="material-task-queue__heading">
            <div>
              <h3>{t('当前材料任务')}</h3>
              <span>{t('挖空生成、原文处理与音频定位')}</span>
            </div>
            <div className="material-task-queue__actions">
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={() => {
                  void loadTasks(true);
                }}
                disabled={refreshing}
              >
                {refreshing ? <LoaderCircle className="spin" size={14} /> : <RotateCcw size={14} />}
                {t('刷新队列')}
              </button>
              <Link className="text-link" to="/jobs">
                {t('全部任务 ')}
                <ArrowRight size={13} />
              </Link>
            </div>
          </div>

          {taskError ? (
            <div className="material-task-queue__error" role="alert">
              <span>{t(taskError)}</span>
              <button type="button" className="text-link" onClick={() => void loadTasks(true)}>
                {t('重试读取')}
              </button>
            </div>
          ) : null}
          {taskLoading ? (
            <p className="material-task-queue__empty">{t('正在读取任务队列…')}</p>
          ) : null}
          {!taskLoading && !taskError && !tasks.length ? (
            <p className="material-task-queue__empty">{t('当前材料暂无处理任务。')}</p>
          ) : null}
          {tasks.length ? (
            <ol className="material-task-queue__list">
              {tasks.slice(0, 5).map((task) => (
                <li
                  className={'material-task material-task--' + task.status}
                  key={task.id}
                  data-task-id={task.id}
                  data-task-type={task.type}
                >
                  <span className="material-task__icon" aria-hidden="true">
                    {task.status === 'succeeded' || task.status === 'needs_review' ? (
                      <Check size={15} />
                    ) : isActive(task) ? (
                      <LoaderCircle className="spin" size={15} />
                    ) : task.status === 'failed' ? (
                      <AlertCircle size={15} />
                    ) : (
                      <Clock3 size={15} />
                    )}
                  </span>
                  <div className="material-task__body">
                    <div className="material-task__title">
                      <strong>{t(taskTitle(task))}</strong>
                      <span className="material-task__status" data-status={task.status}>
                        {task.status === 'running' && task.type === 'generate'
                          ? t('练习正在生成')
                          : t(taskStatusLabel[task.status])}
                      </span>
                      <time>{taskTime(task, locale)}</time>
                    </div>
                    <p className={task.status === 'failed' ? 'is-error' : ''}>
                      {task.status === 'failed'
                        ? (task.error == null ? task.error : t(task.error)) || task.stage
                        : task.stage}
                    </p>
                    {task.progress ? (
                      <TaskProgressPanel
                        progress={task.progress}
                        taskStatus={task.status}
                        taskRunId={task.runId}
                      />
                    ) : null}
                    {task.status === 'queued' && task.type === 'generate' ? (
                      <p>{t('挖空任务正在队列中等待处理。')}</p>
                    ) : null}
                    {retryErrors[task.id] ? (
                      <p className="material-task__retry-error" role="alert">
                        {retryErrors[task.id]}
                      </p>
                    ) : null}
                  </div>
                  {task.status === 'failed' ? (
                    <button
                      type="button"
                      className="button button--outline button--small"
                      onClick={() => void retryTask(task.id)}
                      disabled={Boolean(retryingTaskId)}
                    >
                      {retryingTaskId === task.id ? (
                        <LoaderCircle className="spin" size={14} />
                      ) : (
                        <RotateCcw size={14} />
                      )}
                      {t('重试')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
        </section>
      </details>

      {!generationFirst ? children : null}
    </section>
  );
}

function statusName(status: string) {
  if (status === 'ready') return '已发布';
  if (status === 'needs_review') return '待校对';
  if (status === 'draft') return '草稿';
  return status;
}
