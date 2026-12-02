import { AlertCircle, Check, Clock3, Eye, FilePenLine, LoaderCircle } from 'lucide-react';
import type { TaskStatus, TaskSummary } from '@listening/contracts';
import { TaskProgressPanel } from './task-progress';
import { formatDate } from '../lib/format';
import { useLanguage } from '../i18n/context';
import { useEffect, useState } from 'react';
import { formatClock } from '../lib/progress-units';
import { DownloadProxySettingsLink } from './import-guidance';

const statusLabels: Record<TaskStatus, string> = {
  draft: '待开始',
  queued: '排队中',
  running: '处理中',
  succeeded: '已完成',
  failed: '失败',
  needs_review: '待校对',
  cancelled: '已停止',
};

const taskTitles: Record<string, string> = {
  local_import: '解析本地材料',
  material_import: '导入来源材料',
  material_processing: '处理材料与原文',
  source_refresh: '刷新精选来源',
  source_import: '导入来源候选',
  url_import: '导入链接材料',
  video_fetch: '处理视频画面',
  subtitle_ocr: '画面字幕识别',
  local_transcribe: '本地语音转写',
  local_model_download: '下载本地语音模型',
  local_runtime_install: '安装本地运行环境',
  component_install: '安装扩展组件',
  translate_segments: '逐句中文翻译',
  library_export: '导出讲义',
  ocr_import: '解析文档',
  align: '校准音频与原文',
  transcribe_excerpt: '所选音频语音识别',
  analyze_audio: '分析长静音区间',
  process_text: '按规则清洗与切分',
  generate: '生成挖空练习',
  exercise_generate: '生成挖空练习',
  error_summary: '归纳错词历史',
  backup_create: '创建数据备份',
  backup: '创建数据备份',
  restore_validate: '检查备份文件',
  derived_rebuild: '整理学习历史',
};

export function taskStatusLabel(status: TaskStatus) {
  return statusLabels[status];
}

export function taskTypeTitle(type: string) {
  return taskTitles[type] ?? type.replaceAll('_', ' ');
}

export function TaskStatusIcon({ status }: { status: TaskStatus }) {
  return (
    <span className={'task-icon task-icon--' + status} aria-hidden="true">
      {status === 'succeeded' ? (
        <Check size={17} />
      ) : status === 'failed' ? (
        <AlertCircle size={17} />
      ) : status === 'running' ? (
        <LoaderCircle className="spin" size={17} />
      ) : status === 'draft' ? (
        <FilePenLine size={17} />
      ) : status === 'needs_review' ? (
        <Eye size={17} />
      ) : (
        <Clock3 size={17} />
      )}
    </span>
  );
}

export function TaskSummaryHeader({
  task,
  materialTitle,
}: {
  task: TaskSummary;
  materialTitle?: string;
}) {
  const { t, locale } = useLanguage();
  const title =
    task.type === 'align' && task.inputSummary.transcribe === true
      ? 'AI 音频转文字与时间匹配'
      : taskTypeTitle(task.type);
  const material = task.inputSummary.title || materialTitle;
  const active = task.status === 'running' || task.status === 'queued';
  const [now, setNow] = useState(Date.now());
  const start = task.status === 'queued' ? task.updatedAt : task.runStartedAt;
  const tick = !task.progress && active && Boolean(start);
  useEffect(() => {
    if (!tick) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [tick]);
  const elapsed =
    !task.progress && start
      ? formatClock((active ? now : Date.parse(task.updatedAt)) - Date.parse(start))
      : null;
  const stage = taskStageLabel(task.stage, task.status, t);

  return (
    <>
      <div className="task-title-line">
        <h3>{t(title)}</h3>
        <span className={'task-status task-status--' + task.status}>
          {t(taskStatusLabel(task.status))}
        </span>
        {material ? (
          <span className="task-title-value" data-tooltip={material}>
            {material}
          </span>
        ) : null}
      </div>
      <p
        className={task.status === 'failed' ? 'task-current-error' : 'task-stage'}
        data-tooltip={task.status === 'failed' && task.error ? t(task.error) : undefined}
      >
        {task.status === 'failed' && task.error ? t(task.error) : stage}
      </p>
      {task.status === 'failed' &&
      ['source_refresh', 'source_import', 'url_import'].includes(task.type) ? (
        <p className="task-stage">
          <DownloadProxySettingsLink />
        </p>
      ) : null}
      {task.progress ? (
        <TaskProgressPanel
          progress={task.progress}
          taskStatus={task.status}
          taskRunId={task.runId}
        />
      ) : active ? (
        <div
          className={'task-progress' + (task.status === 'queued' ? ' is-queued' : '')}
          role="progressbar"
          aria-label={stage}
          aria-valuenow={task.status === 'queued' ? 0 : undefined}
        >
          <span />
        </div>
      ) : null}
      <div className="task-meta">
        {elapsed ? <span>{t('已耗时 {0}', 'Elapsed {0}', [elapsed])}</span> : null}
        {task.attempts > 1 ? <span>{t('已运行 {0} 次', '{0} runs', [task.attempts])}</span> : null}
        {task.inputVersion > 1 ? (
          <span>{t('参数已修改 {0} 次', '{0} option updates', [task.inputVersion - 1])}</span>
        ) : null}
        <span>
          {t('更新于 {0}', 'Updated {0}', [
            formatDate(task.updatedAt, { hour: '2-digit', minute: '2-digit' }, locale),
          ])}
        </span>
      </div>
    </>
  );
}

function taskStageLabel(
  stage: string,
  status: TaskStatus,
  t: ReturnType<typeof useLanguage>['t'],
): string {
  switch (stage) {
    case '开始处理':
      return t(stage, 'Starting');
    case '处理完成':
      return t(stage, 'Processing complete');
    case '等待重新处理':
      return t(stage, 'Waiting to restart');
    case '请校对材料后发布':
      return t(stage, 'Review the material before publishing');
    default:
      return t(stage || taskStatusLabel(status));
  }
}
