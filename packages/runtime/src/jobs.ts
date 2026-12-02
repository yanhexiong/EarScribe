import { randomUUID } from 'node:crypto';
import type {
  TaskRecord,
  TaskStatus,
  TaskSummary,
  TranscribeExcerptTaskInput,
} from '@listening/contracts';
import { Task } from '@listening/domain';
import type { RecordPayloadWrite, SqliteStore } from '@listening/storage';
import { summarizeTask, TASK_SUMMARY_CHECKPOINT_KEYS } from './task-summary.js';
import { decodeJobRecord, decodeJobWithoutPayloads } from './record-codecs/jobs.js';
import { isHeavyLocalJob, hasRunningLocalInference } from './local-inference-jobs.js';
import { localInferenceBusy } from './local-inference-slot.js';

export type JobStatus = TaskStatus;
export interface Job extends TaskRecord {}

type JobWithoutPayloads = Omit<Job, 'checkpoints' | 'output'>;
type JobMetadata = Pick<Job, 'id' | 'type' | 'status' | 'runId' | 'leaseUntil'>;
type RunMutation = Partial<
  Pick<Job, 'status' | 'stage' | 'error' | 'failure' | 'output' | 'leaseUntil' | 'progress'>
>;

export class JobQueue<State> {
  private readonly queueListeners = new Set<() => void>();
  private wakePending = false;

  constructor(readonly store: SqliteStore<State>) {}

  onQueued(listener: () => void): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  private notifyQueued(): void {
    if (this.wakePending || !this.queueListeners.size) return;
    this.wakePending = true;
    // Run after the outer SQLite transaction unwinds. Subscribers recheck persisted work.
    queueMicrotask(() => {
      this.wakePending = false;
      for (const listener of this.queueListeners) listener();
    });
  }

  nextWorkerRunAt(now = Date.now()): number | undefined {
    const row = this.store.db
      .prepare(
        `SELECT MIN(available_at) AS next FROM (
           SELECT MIN(COALESCE(next_run_at, '')) AS available_at
           FROM records WHERE collection='jobs' AND status='queued'
           UNION ALL
           SELECT MIN(COALESCE(lease_until, '')) AS available_at
           FROM records WHERE collection='jobs' AND status='running'
         )`,
      )
      .get();
    if (typeof row?.next !== 'string') return undefined;
    const next = Math.max(now, Date.parse(row.next) || now);
    return this.store.get('maintenance', 'active') ? Math.max(now + 800, next) : next;
  }

  enqueue(type: string, input: Record<string, unknown>): Job {
    const job = this.create(type, input, 'queued');
    this.notifyQueued();
    return job;
  }

  enqueueTranscribeExcerpt(input: TranscribeExcerptTaskInput): Job {
    return this.enqueue('transcribe_excerpt', input);
  }

  createDraft(type: string, input: Record<string, unknown>): Job {
    return this.create(type, input, 'draft');
  }

  private create(type: string, input: Record<string, unknown>, status: 'draft' | 'queued'): Job {
    const now = new Date().toISOString();
    const job: Job = {
      id: randomUUID(),
      type,
      status,
      stage: status === 'draft' ? '待开始' : '等待处理',
      input: structuredClone(input),
      createdAt: now,
      updatedAt: now,
      attempts: 0,
      runAttempt: 0,
      checkpoints: {},
      inputVersion: 1,
      history: [],
      events: [{ type: 'created', at: now }],
    };
    return this.store.put('jobs', job.id, job);
  }

  list(): Job[] {
    return this.store
      .list('jobs', decodeJobRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): Job | undefined {
    return this.store.get('jobs', id, decodeJobRecord);
  }

  listSummaries(): TaskSummary[] {
    return this.store
      .listRecordMetadata('jobs', { checkpointKeys: TASK_SUMMARY_CHECKPOINT_KEYS })
      .map(summarizeTask)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getSummary(id: string): TaskSummary | undefined {
    const metadata = this.store.getRecordMetadata('jobs', id, {
      checkpointKeys: TASK_SUMMARY_CHECKPOINT_KEYS,
    });
    return metadata ? summarizeTask(metadata) : undefined;
  }

  /** Explicit detail list; the normal task-list route uses listSummaries instead. */
  listWithCheckpoints(keys: readonly string[]): Job[] {
    const ids = this.store.listRecordMetadata('jobs').map(({ record }) => requireJobId(record.id));
    return ids
      .map((id) => this.getWithCheckpoints(id, keys))
      .filter((job): job is Job => job !== undefined)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  getWithCheckpoints(id: string, keys: readonly string[]): Job | undefined {
    return this.store.getWithCheckpoints('jobs', id, keys, decodeJobRecord);
  }

  /** Reads one checkpoint without decoding the job's other checkpoints. */
  getCheckpoint(id: string, key: string): unknown | undefined;
  getCheckpoint<T>(id: string, key: string, decoder: (value: unknown) => T): T | undefined;
  getCheckpoint(
    id: string,
    key: string,
    decoder?: (value: unknown) => unknown,
  ): unknown | undefined {
    return decoder
      ? this.store.getCheckpoint('jobs', id, key, (value) => decoder(value))
      : this.store.getCheckpoint('jobs', id, key);
  }

  getMetadata(id: string): JobMetadata | undefined {
    const record = this.store.getRecordMetadata('jobs', id)?.record;
    if (!record) return undefined;
    return {
      id: requireJobId(record.id),
      type: requireNonemptyString(record.type, '任务类型'),
      status: requireTaskStatus(record.status),
      ...(record.runId !== undefined
        ? { runId: requireNonemptyString(record.runId, '任务 runId') }
        : {}),
      ...(record.leaseUntil !== undefined
        ? { leaseUntil: requireTimestamp(record.leaseUntil, '任务 leaseUntil') }
        : {}),
    };
  }

  getProgress(id: string): Job['progress'] {
    return this.getSummary(id)?.progress;
  }
  /** Internal domain input for mutations; payload values are persisted separately. */
  private mutationRecord(id: string): Job | undefined {
    const stored = this.store.getWithoutCheckpoints('jobs', id, decodeJobWithoutPayloads);
    return stored ? { ...stored, checkpoints: {} } : undefined;
  }

  private activeSnapshot(id: string, runId: string | undefined): Job {
    this.assertActive(id, runId);
    const job = this.mutationRecord(id);
    if (!job) throw new Error('任务不存在');
    return job;
  }

  assertLease(id: string, runId: string | undefined): void {
    this.assertActive(id, runId);
  }

  /** Progress writes replace only the metadata and history payload. */
  updateProgress(
    id: string,
    patch: Partial<Pick<Job, 'stage' | 'progress' | 'leaseUntil'>>,
    runId: string,
  ): void {
    this.store.transaction(() => {
      const job = this.activeSnapshot(id, runId);
      const next = new Task(job).recordRun(patch, new Date().toISOString(), runId);
      this.persistMutation(id, next);
    });
  }

  assertActive(id: string, runId: string | undefined): void {
    const job = this.getSummary(id);
    if (
      !runId ||
      job?.runId !== runId ||
      job.status !== 'running' ||
      !job.leaseUntil ||
      job.leaseUntil <= new Date().toISOString()
    )
      throw new Error('任务执行权已失效');
  }

  update(id: string, patch: Partial<Job>, runId?: string): void {
    this.store.transaction(() => {
      if (runId && !Object.hasOwn(patch, 'checkpoints')) {
        this.assertActive(id, runId);
        const job = this.mutationRecord(id);
        if (!job) throw new Error('任务不存在');
        if (job.status === 'cancelled' && patch.status !== 'queued') return;
        const now = new Date().toISOString();
        const next = this.makeUpdate(job, patch, runId, now);
        const payloads: RecordPayloadWrite[] = [];
        if (patch.status !== 'queued' && Object.hasOwn(patch, 'output'))
          payloads.push({ kind: 'output', key: '', value: patch.output });
        this.persistMutation(id, next, payloads);
        return;
      }

      const job = this.get(id);
      if (!job) throw new Error('任务不存在');
      if (job.status === 'cancelled' && patch.status !== 'queued') return;
      const now = new Date().toISOString();
      const next = this.makeUpdate(job, patch, runId ?? job.runId, now);
      this.store.put('jobs', id, next);
    });
    if (patch.status === 'queued') this.notifyQueued();
  }

  private makeUpdate(job: Job, patch: Partial<Job>, runId: string | undefined, now: string): Job {
    if (runId ?? job.status === 'running') {
      const activeRunId = runId ?? job.runId;
      if (!activeRunId) throw new Error('任务执行权已失效');
      if (patch.status === 'queued') {
        const failed = new Task(job).recordRun(
          {
            status: 'failed',
            stage: patch.stage ?? '处理阶段失败，等待重试',
            error: patch.error ?? '处理进程中断，任务已从检查点重新排队。',
            failure: patch.failure,
          },
          now,
          activeRunId,
        );
        return {
          ...failed,
          status: 'queued',
          stage: patch.stage ?? '恢复排队',
          error: undefined,
          failure: undefined,
          progress: undefined,
          runStartedAt: undefined,
          runId: undefined,
          leaseUntil: undefined,
          nextRunAt: patch.nextRunAt,
          ...(Object.hasOwn(patch, 'checkpoints') ? { checkpoints: patch.checkpoints ?? {} } : {}),
        };
      }

      const runPatch: RunMutation = {};
      if (patch.status !== undefined) {
        if (patch.status === 'draft') throw new Error('任务状态无效');
        runPatch.status = patch.status;
      }
      if (Object.hasOwn(patch, 'stage')) runPatch.stage = patch.stage;
      if (Object.hasOwn(patch, 'error')) runPatch.error = patch.error;
      if (Object.hasOwn(patch, 'failure')) runPatch.failure = patch.failure;
      if (Object.hasOwn(patch, 'output')) runPatch.output = patch.output;
      if (Object.hasOwn(patch, 'leaseUntil')) runPatch.leaseUntil = patch.leaseUntil;
      if (Object.hasOwn(patch, 'progress')) runPatch.progress = patch.progress;
      const next = new Task(job).recordRun(runPatch, now, activeRunId);
      return Object.hasOwn(patch, 'checkpoints')
        ? { ...next, checkpoints: patch.checkpoints ?? {} }
        : next;
    }

    const next = { ...job, ...patch, updatedAt: now };
    if (patch.status !== 'failed') return next;
    return {
      ...next,
      error: patch.error,
      events: [...job.events, { type: 'failed' as const, at: now, message: patch.error }].slice(
        -200,
      ),
    };
  }

  private persistMutation(
    id: string,
    job: Job,
    extraPayloads: readonly RecordPayloadWrite[] = [],
  ): void {
    this.store.putRecordAndPayloads('jobs', id, job, [
      { kind: 'history', key: '', value: job.history },
      ...extraPayloads,
    ]);
  }

  start(id: string): Job {
    return this.transition(id, (job, now) => new Task(job).start(now));
  }

  updateInput(id: string, patch: Record<string, unknown>, expectedVersion: number): Job {
    return this.transition(id, (job, now) =>
      new Task(job).updateInput(patch, expectedVersion, now),
    );
  }

  restart(
    id: string,
    options: { input?: Record<string, unknown>; expectedVersion?: number } = {},
  ): Job {
    return this.transition(id, (job, now) => {
      if (options.input && options.expectedVersion !== job.inputVersion)
        throw new Error('任务参数已被其他操作修改，请刷新后重试');
      return new Task(job).restart(options.input, now);
    });
  }

  private transition(id: string, make: (job: Job, now: string) => Job): Job {
    const job = this.store.transaction(() => {
      const job = this.get(id);
      if (!job) throw new Error('任务不存在');
      return this.store.put('jobs', id, make(job, new Date().toISOString()));
    });
    if (job.status === 'queued') this.notifyQueued();
    return job;
  }

  claim(): Job | undefined {
    return this.store.transaction(() => {
      if (this.store.get('maintenance', 'active')) return undefined;
      const now = new Date().toISOString();
      const candidates = this.store.listRecordCandidates('jobs', {
        statuses: ['queued', 'running'],
        eligibleAt: now,
        leaseExpiredAt: now,
        limit: 100,
        checkpointKeys: ['externalPending'],
      });
      for (const candidate of candidates) {
        const id = requireJobId(candidate.record.id);
        const status = requireTaskStatus(candidate.record.status);
        if (status === 'running') {
          const expired = this.mutationRecord(id);
          if (!expired) continue;
          const expiredRunId = expired.runId;
          const externalPending =
            candidate.payloads.find(
              (payload) => payload.kind === 'checkpoint' && payload.key === 'externalPending',
            )?.summary.booleanValue ?? false;
          if (!expiredRunId) {
            this.persistMutation(id, {
              ...expired,
              status: 'queued',
              stage: '恢复排队',
              runId: undefined,
              leaseUntil: undefined,
              updatedAt: now,
            });
          } else if (externalPending) {
            const failed = new Task(expired).recordRun(
              {
                status: 'failed',
                stage: '等待外部请求结果',
                error: '服务在外部请求期间中断，结果未知；重试可能再次产生调用费用。',
                failure: {
                  code: 'external_result_unknown',
                  stage: expired.stage,
                  message: '服务在外部请求期间中断，结果未知；重试可能再次产生调用费用。',
                  at: now,
                },
              },
              now,
              expiredRunId,
            );
            this.persistMutation(id, failed);
            continue;
          } else {
            const recovered = new Task(expired).failExpiredRun(
              expiredRunId,
              '处理进程中断，任务已从检查点重新排队。',
              now,
            );
            this.persistMutation(id, recovered);
          }
        }

        const fresh = this.get(id);
        if (fresh?.status === 'queued' && (!fresh.nextRunAt || fresh.nextRunAt <= now)) {
          if (
            isHeavyLocalJob(fresh) &&
            (localInferenceBusy({ store: this.store }) || hasRunningLocalInference(this.store, now))
          )
            continue;
          const claimed = new Task(fresh).beginRun(
            randomUUID(),
            fresh.attempts + 1,
            fresh.runAttempt + 1,
            new Date(Date.now() + 60000).toISOString(),
            now,
          );
          return this.store.put('jobs', fresh.id, claimed);
        }
      }
      return undefined;
    });
  }

  heartbeat(id: string, runId: string): void {
    try {
      this.updateProgress(id, { leaseUntil: new Date(Date.now() + 60000).toISOString() }, runId);
    } catch {
      /* A stopped, removed, or superseded runner cannot renew another run's lease. */
    }
  }

  /** Writes one checkpoint in SQLite; the job's other checkpoints never pass through JS. */
  checkpoint(id: string, key: string, value: unknown, runId?: string): void {
    this.setCheckpoints(id, { [key]: value }, runId);
  }

  /** Atomically writes related checkpoints while preserving all other payloads. */
  setCheckpoints(id: string, checkpoints: Record<string, unknown>, runId?: string): void {
    this.store.transaction(() => {
      const job = runId ? this.activeSnapshot(id, runId) : this.mutationRecord(id);
      if (!job || job.status === 'cancelled') throw new Error('任务已取消');
      const now = new Date().toISOString();
      const activeRunId = runId ?? (job.status === 'running' ? job.runId : undefined);
      if (job.status === 'running' && !activeRunId) throw new Error('任务执行权已失效');
      const next = activeRunId ? new Task(job).recordRun({}, now, activeRunId) : job;
      const payloads: RecordPayloadWrite[] = [
        { kind: 'history', key: '', value: next.history },
        ...Object.entries(checkpoints).map<RecordPayloadWrite>(([key, value]) => ({
          kind: 'checkpoint',
          key,
          value,
        })),
      ];
      this.store.putRecordAndPayloads('jobs', id, { ...next, updatedAt: now }, payloads);
    });
  }

  /** Reuses checkpoints for the same parameters and keeps the full attempt history. */
  retry(id: string): Job {
    const job = this.store.transaction(() => {
      const job = this.mutationRecord(id);
      if (!job) throw new Error('任务不存在');
      if (!['failed', 'cancelled'].includes(job.status)) throw new Error('任务当前不能重试');
      const now = new Date().toISOString();
      const next = {
        ...job,
        status: 'queued' as const,
        error: undefined,
        failure: undefined,
        stage: '等待重试',
        leaseUntil: undefined,
        runId: undefined,
        nextRunAt: undefined,
        runAttempt: 0,
        runStartedAt: undefined,
        progress: undefined,
        events: [...job.events, { type: 'retry_queued' as const, at: now }].slice(-200),
        updatedAt: now,
      };
      this.persistMutation(id, next, [
        { kind: 'checkpoint', key: 'externalPending', value: false },
      ]);
      const retried = this.get(id);
      if (!retried) throw new Error('任务重试后未能读取');
      return retried;
    });
    this.notifyQueued();
    return job;
  }

  cancel(id: string): Job {
    return this.transition(id, (job, now) => new Task(job).stop(now));
  }

  stop(id: string): Job {
    return this.cancel(id);
  }

  remove(id: string): Job {
    return this.store.transaction(() => {
      const job = this.get(id);
      if (!job) throw new Error('任务不存在');
      const removed = new Task(job).delete(new Date().toISOString());
      this.store.remove('jobs', id);
      return removed;
    });
  }
}

function requireJobId(value: unknown): string {
  return requireNonemptyString(value, '任务 ID');
}

function requireNonemptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label}无效`);
  return value;
}

function requireTimestamp(value: unknown, label: string): string {
  const timestamp = requireNonemptyString(value, label);
  if (!Number.isFinite(Date.parse(timestamp))) throw new Error(`${label}无效`);
  return timestamp;
}

function requireTaskStatus(value: unknown): TaskStatus {
  switch (value) {
    case 'draft':
    case 'queued':
    case 'running':
    case 'succeeded':
    case 'failed':
    case 'needs_review':
    case 'cancelled':
      return value;
    default:
      throw new Error('任务状态无效');
  }
}
