import type {
  TaskEventRecord,
  TaskFailureDetails,
  TaskProgress,
  TaskProgressStep,
  TaskRecord,
  TaskRunRecord,
} from '@listening/contracts';
import type { RecordDecodeContext } from '@listening/storage';
import {
  finiteNumber,
  nonemptyString,
  nonnegativeInteger,
  object,
  oneOf,
  rows,
  string,
  timestamp,
} from './common.js';

type JobWithoutPayloads = Omit<TaskRecord, 'checkpoints' | 'output'>;
type TaskCore = Omit<TaskRecord, 'checkpoints' | 'output' | 'history' | 'events'>;

const taskStatuses = [
  'draft',
  'queued',
  'running',
  'succeeded',
  'failed',
  'needs_review',
  'cancelled',
] as const;
const runStatuses = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'needs_review',
  'cancelled',
] as const;
const eventTypes = [
  'created',
  'input_updated',
  'started',
  'run_started',
  'stage_changed',
  'stopped',
  'retry_queued',
  'restarted',
  'succeeded',
  'failed',
  'needs_review',
  'deleted',
] as const;
const progressStatuses = [
  'running',
  'completed',
  'warning',
  'failed',
  'cancelled',
  'skipped',
] as const;

export function validateJobRecord(value: unknown, context: RecordDecodeContext): unknown {
  const source = object(value, context, 'record');
  decodeTaskCore(source, context);
  if (source.checkpoints !== undefined) decodeCheckpoints(source.checkpoints, context);
  if (source.history !== undefined) decodeTaskHistory(source.history, context);
  if (source.events !== undefined) decodeTaskEvents(source.events, context);
  return value;
}

export function decodeJobRecord(value: unknown, context: RecordDecodeContext): TaskRecord {
  const source = object(value, context, 'record');
  const core = decodeTaskCore(source, context);
  const result: TaskRecord = {
    ...source,
    ...core,
    checkpoints: decodeCheckpoints(source.checkpoints, context),
    history: decodeTaskHistory(source.history, context),
    events: decodeTaskEvents(source.events, context),
  };
  if (source.output !== undefined) result.output = source.output;
  return result;
}

export function decodeJobWithoutPayloads(
  value: unknown,
  context: RecordDecodeContext,
): JobWithoutPayloads {
  const source = object(value, context, 'record');
  const core = decodeTaskCore(source, context);
  return {
    ...source,
    ...core,
    history: decodeTaskHistory(source.history, context),
    events: decodeTaskEvents(source.events, context),
  };
}

function decodeTaskCore(source: Record<string, unknown>, context: RecordDecodeContext): TaskCore {
  const id = nonemptyString(source.id, context, 'id');
  if (id !== context.id)
    throw new Error(`${context.collection}/${context.id} record.id 与存储主键不一致`);
  const status = oneOf(source.status, taskStatuses, context, 'status');
  const result: TaskCore = {
    id,
    type: nonemptyString(source.type, context, 'type'),
    status,
    stage: string(source.stage, context, 'stage'),
    input: object(source.input, context, 'input'),
    createdAt: timestamp(source.createdAt, context, 'createdAt'),
    updatedAt: timestamp(source.updatedAt, context, 'updatedAt'),
    attempts: nonnegativeInteger(source.attempts, context, 'attempts'),
    runAttempt: nonnegativeInteger(source.runAttempt, context, 'runAttempt'),
    inputVersion: positiveInteger(source.inputVersion, context, 'inputVersion'),
  };
  if (source.error !== undefined) result.error = string(source.error, context, 'error');
  if (source.failure !== undefined)
    result.failure = decodeFailure(source.failure, context, 'failure');
  if (source.runStartedAt !== undefined)
    result.runStartedAt = timestamp(source.runStartedAt, context, 'runStartedAt');
  if (source.leaseUntil !== undefined)
    result.leaseUntil = timestamp(source.leaseUntil, context, 'leaseUntil');
  if (source.runId !== undefined) result.runId = nonemptyString(source.runId, context, 'runId');
  if (source.nextRunAt !== undefined)
    result.nextRunAt = timestamp(source.nextRunAt, context, 'nextRunAt');
  if (source.progress !== undefined) result.progress = decodeProgress(source.progress, context);
  return result;
}

function decodeCheckpoints(value: unknown, context: RecordDecodeContext): Record<string, unknown> {
  return object(value, context, 'checkpoints');
}

function decodeTaskHistory(value: unknown, context: RecordDecodeContext): TaskRunRecord[] {
  return rows(value, context, 'history', (entry, current, path) => {
    const source = object(entry, current, path);
    const status = oneOf(source.status, runStatuses, current, `${path}.status`);
    const result: TaskRunRecord = {
      ...source,
      runId: nonemptyString(source.runId, current, `${path}.runId`),
      attempt: positiveInteger(source.attempt, current, `${path}.attempt`),
      input: object(source.input, current, `${path}.input`),
      status,
      stage: string(source.stage, current, `${path}.stage`),
      startedAt: timestamp(source.startedAt, current, `${path}.startedAt`),
      updatedAt: timestamp(source.updatedAt, current, `${path}.updatedAt`),
    };
    if (source.error !== undefined) result.error = string(source.error, current, `${path}.error`);
    if (source.failure !== undefined)
      result.failure = decodeFailure(source.failure, current, `${path}.failure`);
    if (source.finishedAt !== undefined)
      result.finishedAt = timestamp(source.finishedAt, current, `${path}.finishedAt`);
    if (source.progress !== undefined)
      result.progress = decodeProgress(source.progress, current, `${path}.progress`);
    return result;
  });
}

function decodeFailure(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): TaskFailureDetails {
  const source = object(value, context, path);
  const failure: TaskFailureDetails = {
    code: nonemptyString(source.code, context, `${path}.code`),
    stage: string(source.stage, context, `${path}.stage`),
    message: string(source.message, context, `${path}.message`),
    at: timestamp(source.at, context, `${path}.at`),
  };
  for (const key of ['cause', 'stderr', 'stack'] as const) {
    if (source[key] !== undefined) failure[key] = string(source[key], context, `${path}.${key}`);
  }
  return failure;
}

function decodeTaskEvents(value: unknown, context: RecordDecodeContext): TaskEventRecord[] {
  return rows(value, context, 'events', (entry, current, path) => {
    const source = object(entry, current, path);
    const result: TaskEventRecord = {
      ...source,
      type: oneOf(source.type, eventTypes, current, `${path}.type`),
      at: timestamp(source.at, current, `${path}.at`),
    };
    if (source.runId !== undefined)
      result.runId = nonemptyString(source.runId, current, `${path}.runId`);
    if (source.message !== undefined)
      result.message = string(source.message, current, `${path}.message`);
    return result;
  });
}

function decodeProgress(
  value: unknown,
  context: RecordDecodeContext,
  path = 'progress',
): TaskProgress {
  const source = object(value, context, path);
  return {
    ...source,
    runId: nonemptyString(source.runId, context, `${path}.runId`),
    startedAt: timestamp(source.startedAt, context, `${path}.startedAt`),
    updatedAt: timestamp(source.updatedAt, context, `${path}.updatedAt`),
    currentStepKey: nonemptyString(source.currentStepKey, context, `${path}.currentStepKey`),
    steps: rows(source.steps, context, `${path}.steps`, decodeProgressStep),
  };
}

function decodeProgressStep(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): TaskProgressStep {
  const source = object(value, context, path);
  const result: TaskProgressStep = {
    ...source,
    key: nonemptyString(source.key, context, `${path}.key`),
    label: string(source.label, context, `${path}.label`),
    status: oneOf(source.status, progressStatuses, context, `${path}.status`),
    startedAt: timestamp(source.startedAt, context, `${path}.startedAt`),
    updatedAt: timestamp(source.updatedAt, context, `${path}.updatedAt`),
  };
  for (const key of ['finishedAt', 'detail', 'unitLabel'] as const) {
    const entry = source[key];
    if (entry === undefined) continue;
    result[key] =
      key === 'finishedAt'
        ? timestamp(entry, context, `${path}.${key}`)
        : string(entry, context, `${path}.${key}`);
  }
  if (source.unit !== undefined)
    result.unit = oneOf(
      source.unit,
      ['bytes', 'seconds', 'count'] as const,
      context,
      `${path}.unit`,
    );
  for (const key of ['completedUnits', 'totalUnits'] as const) {
    if (source[key] !== undefined)
      result[key] = nonnegativeMeasurement(source[key], context, `${path}.${key}`);
  }
  if (source.measuredProgress !== undefined) {
    const progress = finiteNumber(source.measuredProgress, context, `${path}.measuredProgress`);
    if (progress < 0 || progress > 1)
      throw new Error(
        `${context.collection}/${context.id} ${context.path}.${path}.measuredProgress 越界`,
      );
    result.measuredProgress = progress;
  }
  for (const key of [
    'processedMs',
    'durationMs',
    'matchedWords',
    'totalWords',
    'matchedSegments',
    'totalSegments',
  ] as const) {
    if (source[key] !== undefined)
      result[key] = nonnegativeInteger(source[key], context, `${path}.${key}`);
  }
  return result;
}

function nonnegativeMeasurement(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): number {
  const result = finiteNumber(value, context, path);
  if (result >= 0) return result;
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path} 必须非负`);
}

function positiveInteger(value: unknown, context: RecordDecodeContext, path: string): number {
  const result = nonnegativeInteger(value, context, path);
  if (result > 0) return result;
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path} 必须为正`);
}
