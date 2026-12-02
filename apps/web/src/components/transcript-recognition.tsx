import { useCopy } from '../i18n/context';
import { PlatformSettingsLink } from '../platform/links';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { processingRequest } from '../api/processing';
import { useTaskDetail } from '../lib/use-task-detail';
import { TaskProgressPanel } from './task-progress';
import { formatTimecode } from '../lib/timecode';
import { useTask } from '../features/transcript-workspace/use-task';
import './transcript-recognition.css';
import { InlineTextDiff } from './inline-text-diff';

export function TranscriptRecognition({
  materialId,
  revisionId,
  segmentIds,
  sourceText,
  startMs,
  endMs,
  durationMs,
  model,
  configured,
  disabled = false,
  onApply,
  onBusyChange,
}: {
  materialId: string;
  revisionId: string;
  segmentIds: string[];
  sourceText: string;
  startMs: number | null;
  endMs: number | null;
  durationMs: number;
  model: string;
  configured: boolean;
  disabled?: boolean;
  onApply: (text: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const t = useCopy();
  const [submitting, setSubmitting] = useState(false);
  const [taskId, setTaskId] = useState('');
  const [candidate, setCandidate] = useState('');
  const [hasResult, setHasResult] = useState(false);
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(false);
  const requestedText = useRef('');
  const taskState = useTask(taskId);
  const task = taskState.task;
  const detailResource = useTaskDetail(task, {
    enabled: Boolean(
      taskId && task?.id === taskId && ['succeeded', 'needs_review'].includes(task.status),
    ),
  });
  const detailError = detailResource.state.status === 'error' ? detailResource.state.message : '';
  const pending =
    submitting ||
    Boolean(
      taskId && !taskState.notFound && (!task || ['queued', 'running'].includes(task.status)),
    );
  const stale = Boolean(candidate && requestedText.current !== sourceText && !applied);
  const rangeStart = startMs;
  const rangeEnd = endMs;
  const rangeError =
    rangeStart == null ||
    rangeEnd == null ||
    !Number.isFinite(rangeStart) ||
    !Number.isFinite(rangeEnd) ||
    rangeStart < 0 ||
    rangeEnd <= rangeStart ||
    rangeEnd > durationMs
      ? '请在时间轴框选本句音频，或填写本句开始和结束时间。'
      : rangeEnd - rangeStart > 120_000
        ? '单次识别范围最多 120 秒，请缩小选区。'
        : '';

  useEffect(() => {
    onBusyChange(pending);
    return () => onBusyChange(false);
  }, [pending, onBusyChange]);
  useEffect(() => {
    if (!taskId || !task || task.id !== taskId) return;
    if (['failed', 'cancelled'].includes(task.status))
      setError(task.error || '语音识别已停止，可调整范围后重试。');
    else if (['succeeded', 'needs_review'].includes(task.status)) setError('');
  }, [task, taskId]);

  useEffect(() => {
    const state = detailResource.state;
    if (state.status !== 'loaded') return;
    const output = state.detail.output;
    const text =
      output && typeof output === 'object' && !Array.isArray(output)
        ? Reflect.get(output, 'text')
        : undefined;
    if (typeof text === 'string' && text.trim()) {
      setCandidate(text);
      setHasResult(true);
      setError('');
    } else setError('语音识别没有返回有效文字，可以调整范围后重试。');
  }, [detailResource.state]);

  async function recognize() {
    if (disabled || pending || rangeError || !configured) return;
    setSubmitting(true);
    setError('');
    setCandidate('');
    setHasResult(false);
    setApplied(false);
    setTaskId('');
    requestedText.current = sourceText;
    try {
      const created = await processingRequest<{ jobId: string }>(
        `/materials/${encodeURIComponent(materialId)}/transcription-preview`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            materialRevisionId: revisionId,
            segmentIds,
            startMs: rangeStart,
            endMs: rangeEnd,
          }),
        },
      );
      if (!created.jobId) throw new Error('识别任务没有返回编号。');
      setTaskId(created.jobId);
    } catch (reason) {
      setError(
        reason instanceof Error && reason.name === 'TimeoutError'
          ? '提交识别任务超时，请先到处理任务检查是否已创建。'
          : reason instanceof Error
            ? reason.message
            : '无法开始语音识别。',
      );
    } finally {
      setSubmitting(false);
    }
  }
  async function stop() {
    await taskState.cancel();
  }

  function retryTaskRead() {
    detailResource.retry();
    void taskState.refresh();
  }

  return (
    <section className="transcript-recognition" aria-label={t('语音模型识别')}>
      <div className="transcript-recognition__heading">
        <div>
          <strong>{t('原文识别有误？')}</strong>
          <p>
            {t('语音模型：')}
            {configured ? model || t('已配置语音服务') : t('尚未配置')}
          </p>
        </div>
        <PlatformSettingsLink>{t('配置语音模型')}</PlatformSettingsLink>
      </div>
      <p>
        {t(
          '直接识别当前选区。若一句被拆成两段，先合并下一句，再调整共同的起止点；识别结果先预览，再决定是否采用。',
        )}
      </p>
      <div className="transcript-recognition__range">
        <p className="transcript-recognition__selected-range">
          {t('识别范围：')}
          <strong>
            {rangeStart == null ? t('未设置开始') : formatTimecode(rangeStart)} →{' '}
            {rangeEnd == null ? t('未设置结束') : formatTimecode(rangeEnd)}
          </strong>
          <span>{t('与当前句时间轴选区同步')}</span>
        </p>
        <button
          type="button"
          className="button button--outline"
          disabled={disabled || pending || !configured || Boolean(rangeError)}
          onClick={() => void recognize()}
        >
          {pending ? t('正在识别音频…') : t('用语音模型识别此范围')}
        </button>
      </div>
      {rangeError ? <p role="status">{t(rangeError)}</p> : null}
      {submitting ? (
        <p role="status">
          {t('正在提交语音识别任务… ')}
          <Link to="/jobs">{t('查看处理任务')}</Link>
        </p>
      ) : null}
      {task?.progress ? (
        <TaskProgressPanel
          progress={task.progress}
          taskStatus={task.status}
          taskRunId={task.runId}
        />
      ) : null}
      {taskId ? (
        <p role="status">
          {task?.stage || t('识别任务已提交')}{' '}
          <Link to={'/jobs?task=' + encodeURIComponent(taskId)}>{t('查看任务')}</Link>
          {pending ? (
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={() => void stop()}
            >
              {t('停止识别')}
            </button>
          ) : null}
        </p>
      ) : null}
      {task && ['failed', 'cancelled'].includes(task.status) ? (
        <p role="alert">
          {(task.error == null ? task.error : t(task.error)) ||
            t('识别已停止，可调整范围后重新识别。')}
        </p>
      ) : null}
      {detailError || error || taskState.error ? (
        <p role="alert">
          {t(detailError) || t(error) || t(taskState.error)}
          {taskId ? (
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={retryTaskRead}
            >
              {t('重试读取结果')}
            </button>
          ) : null}
        </p>
      ) : null}
      {hasResult ? (
        <div className="transcript-recognition__result">
          <label>
            {t('识别结果')}
            <textarea
              aria-label={t('识别结果')}
              value={candidate}
              disabled={applied}
              onChange={(event) => setCandidate(event.target.value)}
              rows={4}
            />
            <InlineTextDiff before={sourceText} after={candidate} />
          </label>
          {stale ? (
            <p role="status">{t('原文已在识别后修改，请重新识别以免覆盖当前修改。')}</p>
          ) : null}
          <button
            type="button"
            className="button button--primary"
            disabled={stale || applied || !candidate.trim()}
            onClick={() => {
              onApply(candidate.trim());
              setApplied(true);
            }}
          >
            {applied ? t('已采用，待试听确认并保存') : t('采用识别文字')}
          </button>
        </div>
      ) : null}
    </section>
  );
}
