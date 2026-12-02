import type {
  TaskEventRecord,
  TaskEventType,
  TaskRecord,
  TaskProgress,
  TaskProgressStepStatus,
  TaskRunRecord,
  TaskStatus,
} from '@listening/contracts';

export class Task<Input extends Record<string, unknown> = Record<string, unknown>> {
  constructor(readonly record: TaskRecord<Input>) {}

  start(at: string): TaskRecord<Input> {
    this.assertStatus(['draft'], '任务当前不能开始');
    return this.withEvent(
      {
        ...this.record,
        status: 'queued',
        stage: '等待处理',
        error: undefined,
        failure: undefined,
        runAttempt: 0,
        runStartedAt: undefined,
        updatedAt: at,
      },
      { type: 'started', at },
    );
  }

  updateInput(patch: Partial<Input>, expectedVersion: number, at: string): TaskRecord<Input> {
    if (expectedVersion !== this.record.inputVersion)
      throw new Error('任务参数已被其他操作修改，请刷新后重试');
    this.assertStatus(
      ['draft', 'failed', 'cancelled', 'succeeded', 'needs_review'],
      '处理中不能修改参数',
    );
    const input = { ...this.record.input, ...structuredClone(patch) } as Input;
    return this.withEvent(
      {
        ...this.record,
        input,
        inputVersion: this.record.inputVersion + 1,
        runAttempt: 0,
        runStartedAt: undefined,
        status: 'draft',
        stage: '待开始',
        output: undefined,
        error: undefined,
        failure: undefined,
        runId: undefined,
        leaseUntil: undefined,
        nextRunAt: undefined,
        checkpoints: {},
        progress: undefined,
        updatedAt: at,
      },
      { type: 'input_updated', at },
    );
  }

  restart(patch: Partial<Input> | undefined, at: string): TaskRecord<Input> {
    this.assertStatus(['failed', 'cancelled', 'succeeded', 'needs_review'], '任务当前不能重新开始');
    const input = patch
      ? ({ ...this.record.input, ...structuredClone(patch) } as Input)
      : this.record.input;
    const changed =
      patch !== undefined && JSON.stringify(input) !== JSON.stringify(this.record.input);
    const next = {
      ...this.record,
      input,
      inputVersion: this.record.inputVersion + (changed ? 1 : 0),
      runAttempt: 0,
      runStartedAt: undefined,
      status: 'queued' as const,
      stage: '等待重新处理',
      output: undefined,
      error: undefined,
      failure: undefined,
      runId: undefined,
      leaseUntil: undefined,
      nextRunAt: undefined,
      checkpoints: {},
      progress: undefined,
      updatedAt: at,
    };
    return this.withEvent(next, { type: 'restarted', at });
  }

  stop(at: string): TaskRecord<Input> {
    this.assertStatus(['queued', 'running'], '任务当前不能停止');
    const progress = this.finishProgress('cancelled', at);
    const history = this.record.history.map((run) =>
      run.runId === this.record.runId && run.status === 'running'
        ? {
            ...run,
            status: 'cancelled' as const,
            stage: '已停止',
            updatedAt: at,
            finishedAt: at,
            ...(progress ? { progress } : {}),
          }
        : run,
    );
    return this.withEvent(
      {
        ...this.record,
        history,
        progress,
        status: 'cancelled',
        stage: '已停止',
        runId: undefined,
        leaseUntil: undefined,
        error: undefined,
        failure: undefined,
        updatedAt: at,
      },
      { type: 'stopped', at, runId: this.record.runId },
    );
  }

  beginRun(
    runId: string,
    attempt: number,
    runAttempt: number,
    leaseUntil: string,
    at: string,
  ): TaskRecord<Input> {
    if (this.record.status !== 'queued') throw new Error('任务当前不能领取');
    const run: TaskRunRecord<Input> = {
      runId,
      attempt,
      input: structuredClone(this.record.input),
      status: 'running',
      stage: '开始处理',
      startedAt: at,
      updatedAt: at,
    };
    return this.withEvent(
      {
        ...this.record,
        progress: undefined,
        status: 'running',
        stage: '开始处理',
        error: undefined,
        failure: undefined,
        runId,
        attempts: attempt,
        runAttempt,
        runStartedAt: at,
        leaseUntil,
        history: [...this.record.history, run],
        updatedAt: at,
      },
      { type: 'run_started', at, runId },
    );
  }

  recordRun(
    patch: Partial<
      Pick<
        TaskRecord<Input>,
        'status' | 'stage' | 'error' | 'failure' | 'output' | 'leaseUntil' | 'progress'
      >
    >,
    at: string,
    runId: string,
  ): TaskRecord<Input> {
    if (this.record.runId !== runId || this.record.status !== 'running')
      throw new Error('任务执行权已失效');
    const status = patch.status ?? this.record.status;
    const terminal = ['succeeded', 'failed', 'needs_review', 'cancelled'].includes(status);
    const progress = Object.hasOwn(patch, 'progress') ? patch.progress : this.record.progress;
    const finalizedProgress = terminal && progress ? finalizeProgress(progress, at) : progress;
    const eventType: TaskEventType | undefined =
      status !== this.record.status
        ? status === 'succeeded'
          ? 'succeeded'
          : status === 'failed'
            ? 'failed'
            : status === 'needs_review'
              ? 'needs_review'
              : status === 'cancelled'
                ? 'stopped'
                : undefined
        : patch.stage && patch.stage !== this.record.stage
          ? 'stage_changed'
          : undefined;
    const message = status === 'failed' ? patch.error : undefined;
    const history = this.record.history.map((run) =>
      run.runId === runId
        ? {
            ...run,
            status: status as Exclude<TaskStatus, 'draft'>,
            stage: patch.stage ?? run.stage,
            error: status === 'failed' ? patch.error : run.error,
            failure: status === 'failed' ? patch.failure : run.failure,
            updatedAt: at,
            ...(finalizedProgress ? { progress: finalizedProgress } : {}),
            ...(terminal ? { finishedAt: at } : {}),
          }
        : run,
    );
    const next: TaskRecord<Input> = {
      ...this.record,
      ...patch,
      ...(finalizedProgress ? { progress: finalizedProgress } : {}),
      status,
      history,
      error: status === 'failed' ? patch.error : status === 'running' ? patch.error : undefined,
      failure: status === 'failed' ? patch.failure : undefined,
      runId: terminal ? undefined : runId,
      leaseUntil: terminal ? undefined : (patch.leaseUntil ?? this.record.leaseUntil),
      updatedAt: at,
    };
    return eventType ? this.withEvent(next, { type: eventType, at, runId, message }) : next;
  }

  failExpiredRun(runId: string, error: string, at: string): TaskRecord<Input> {
    if (this.record.runId !== runId || this.record.status !== 'running') return this.record;
    const failed = this.recordRun({ status: 'failed', stage: '执行中断', error }, at, runId);
    return {
      ...failed,
      status: 'queued',
      runStartedAt: undefined,
      stage: '恢复排队',
      error: undefined,
      failure: undefined,
      progress: undefined,
      updatedAt: at,
    };
  }

  delete(at: string): TaskRecord<Input> {
    const stopped = ['queued', 'running'].includes(this.record.status)
      ? this.stop(at)
      : this.record;
    return this.withEvent(
      {
        ...stopped,
        status: 'cancelled',
        stage: '已删除',
        runId: undefined,
        leaseUntil: undefined,
        updatedAt: at,
      },
      { type: 'deleted', at },
    );
  }

  private assertStatus(statuses: TaskStatus[], message: string): void {
    if (!statuses.includes(this.record.status)) throw new Error(message);
  }

  private finishProgress(status: TaskProgressStepStatus, at: string): TaskProgress | undefined {
    const progress = this.record.progress;
    if (!progress) return undefined;
    const steps = progress.steps.map((step) =>
      step.status === 'running' ? { ...step, status, updatedAt: at, finishedAt: at } : step,
    );
    return { ...progress, updatedAt: at, steps };
  }

  private withEvent(record: TaskRecord<Input>, event: TaskEventRecord): TaskRecord<Input> {
    return { ...record, events: [...record.events, event].slice(-200) };
  }
}

function finalizeProgress(progress: TaskProgress, at: string): TaskProgress {
  const steps = progress.steps.map((step) => {
    if (step.status !== 'running') return step;
    return {
      ...step,
      status: 'skipped' as const,
      updatedAt: at,
      finishedAt: at,
    };
  });
  return { ...progress, updatedAt: at, steps };
}
