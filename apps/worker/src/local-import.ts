import type { TaskProgress, TaskProgressStep } from '@listening/contracts';
import { type Job, type Runtime, type VideoPreparationProgress } from '@listening/runtime';
import type { TextParserPort } from '@listening/materials';
import { runLocalImportWorkflow } from './local-import-stages.js';
import { localImportInputSchema } from './local-import-context.js';
import type { LocalImportContext } from './local-import-context.js';

export { localImportInputSchema } from './local-import-context.js';

function reportVideoPreparation(
  runtime: Runtime,
  job: Job,
  mode: 'remux' | 'transcode',
  completedMs: number,
  totalMs: number,
): void {
  if (!job.runId) return;
  const now = new Date().toISOString();
  const key = 'prepare-video';
  const label = mode === 'remux' ? '整理视频封装' : '转码视频画面（浏览器兼容）';
  const current = runtime.jobs.getProgress(job.id);
  const previous = current?.runId === job.runId ? current : undefined;
  const existing = previous?.steps.find((step) => step.key === key);
  const step: TaskProgressStep = {
    ...existing,
    key,
    label,
    status: 'running',
    startedAt: existing?.startedAt ?? now,
    updatedAt: now,
    completedUnits: Math.floor(completedMs / 1000),
    totalUnits: Math.ceil(totalMs / 1000),
    unit: 'seconds',
    detail: `${mode === 'remux' ? '复用视频编码' : '重新编码'} ${formatDuration(completedMs)} / ${formatDuration(totalMs)}`,
  };
  const steps = previous ? [...previous.steps] : [];
  const index = steps.findIndex((item) => item.key === key);
  if (index < 0) steps.push(step);
  else steps[index] = step;
  const progress: TaskProgress = {
    runId: job.runId,
    startedAt: previous?.startedAt ?? now,
    updatedAt: now,
    currentStepKey: key,
    steps: steps.slice(-160),
  };
  runtime.jobs.updateProgress(job.id, { stage: label, progress }, job.runId);
  job.progress = progress;
  job.stage = label;
}

function createVideoProgressReporter(runtime: Runtime, job: Job) {
  let lastWrite = 0;
  return (progress: VideoPreparationProgress) => {
    const now = Date.now();
    if (progress.completedMs < progress.totalMs && now - lastWrite < 1000) return;
    lastWrite = now;
    reportVideoPreparation(runtime, job, progress.mode, progress.completedMs, progress.totalMs);
  };
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export async function importLocal(runtime: Runtime, job: Job, parser: TextParserPort) {
  const input = localImportInputSchema.parse(job.input);
  const controller = new AbortController();
  const active = () => {
    controller.signal.throwIfAborted();
    runtime.jobs.assertActive(job.id, job.runId);
  };
  const timer = setInterval(() => {
    try {
      runtime.jobs.assertActive(job.id, job.runId);
    } catch (error) {
      controller.abort(error);
    }
  }, 250);
  timer.unref();
  const context: LocalImportContext = {
    runtime,
    job,
    parser,
    input,
    signal: controller.signal,
    active,
    videoProgress: createVideoProgressReporter(runtime, job),
  };
  try {
    active();
    return await runLocalImportWorkflow(context);
  } finally {
    clearInterval(timer);
  }
}
