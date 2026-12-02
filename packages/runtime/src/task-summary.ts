import type {
  TaskOutputSummary,
  TaskProgress,
  TaskProgressStep,
  TaskProgressStepStatus,
  TaskProgressStepUnit,
  TaskStatus,
  TaskSummary,
} from '@listening/contracts';
import {
  parseTaskInputSummary,
  taskOutputSummaryArrays,
  taskOutputSummaryFields,
  taskTranslationSummaryCountFields,
} from '@listening/contracts';
import type { RecordMetadata } from '@listening/storage';

type TaskPayloadMetadata = RecordMetadata['payloads'][number];

export const TASK_SUMMARY_CHECKPOINT_KEYS = [
  'externalPending',
  'ocrRetries',
  'ocrWarnings',
  'ocrCleanup',
  'subtitleDeduplication',
  'subtitleWordVotes',
] as const;

export function summarizeTask(metadata: RecordMetadata): TaskSummary {
  const { payloads } = metadata;
  const task = record(metadata.record, 'task metadata');
  const status = decodeStatus(task.status);
  const attempts = decodeCount(task.attempts, 'attempts');
  const runAttempt = decodeCount(task.runAttempt, 'runAttempt');
  const inputVersion = decodeCount(task.inputVersion, 'inputVersion', 1);
  const outputPayload = payloads.find((payload) => payload.kind === 'output');
  const progress = decodeProgress(task.progress);

  return {
    id: decodeNonemptyString(task.id, 'id'),
    type: decodeNonemptyString(task.type, 'type'),
    status,
    stage: decodeString(task.stage, 'stage'),
    ...(task.error !== undefined ? { error: decodeString(task.error, 'error') } : {}),
    createdAt: decodeTimestamp(task.createdAt, 'createdAt'),
    updatedAt: decodeTimestamp(task.updatedAt, 'updatedAt'),
    ...(task.leaseUntil !== undefined
      ? { leaseUntil: decodeTimestamp(task.leaseUntil, 'leaseUntil') }
      : {}),
    ...(task.runId !== undefined ? { runId: decodeNonemptyString(task.runId, 'runId') } : {}),
    attempts,
    ...(task.runStartedAt !== undefined
      ? { runStartedAt: decodeTimestamp(task.runStartedAt, 'runStartedAt') }
      : {}),
    ...(task.nextRunAt !== undefined
      ? { nextRunAt: decodeTimestamp(task.nextRunAt, 'nextRunAt') }
      : {}),
    ...(progress ? { progress } : {}),
    runAttempt,
    inputVersion,
    historyCount: decodeCount(metadata.historyCount, 'historyCount'),
    inputSummary: parseTaskInputSummary(metadata.inputSummary),
    ...(outputPayload ? { outputSummary: decodeOutputSummary(outputPayload.summary) } : {}),
    checkpointSummary: summarizeCheckpoints(payloads),
  };
}

function decodeOutputSummary(value: unknown): TaskOutputSummary {
  const source = record(value, 'outputSummary');
  const shape = decodeShape(source.shape);
  const byteLength = decodeCount(source.byteLength, 'outputSummary.byteLength');
  const booleanValue = source.booleanValue;
  if (booleanValue !== undefined && typeof booleanValue !== 'boolean')
    throw new Error('任务输出摘要字段无效：booleanValue');

  const fieldsSource =
    source.fields === undefined ? {} : record(source.fields, 'outputSummary.fields');
  const fields: NonNullable<TaskOutputSummary['fields']> = {};
  for (const key of taskOutputSummaryFields) {
    const field = fieldsSource[key];
    if (field === undefined) continue;
    if (taskTranslationSummaryCountFields.some((countField) => countField === key)) {
      if (typeof field !== 'number' || !Number.isSafeInteger(field) || field < 0) continue;
    } else if (key === 'translationImportError' && typeof field !== 'string') {
      continue;
    }
    if (
      field !== null &&
      typeof field !== 'string' &&
      typeof field !== 'number' &&
      typeof field !== 'boolean'
    )
      throw new Error(`任务输出摘要字段无效：${key}`);
    fields[key] = typeof field === 'number' ? decodeCount(field, `outputSummary.${key}`) : field;
  }

  const lengthsSource =
    source.arrayLengths === undefined
      ? {}
      : record(source.arrayLengths, 'outputSummary.arrayLengths');
  const arrayLengths: NonNullable<TaskOutputSummary['arrayLengths']> = {};
  for (const key of taskOutputSummaryArrays) {
    const length = lengthsSource[key];
    if (length !== undefined) arrayLengths[key] = decodeCount(length, `outputSummary.${key}`);
  }

  return {
    shape,
    byteLength,
    ...(booleanValue !== undefined ? { booleanValue } : {}),
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(Object.keys(arrayLengths).length ? { arrayLengths } : {}),
  };
}

function summarizeCheckpoints(
  payloads: readonly TaskPayloadMetadata[],
): TaskSummary['checkpointSummary'] {
  const result: TaskSummary['checkpointSummary'] = {};
  for (const payload of payloads) {
    if (payload.kind !== 'checkpoint') continue;
    const summary = record(payload.summary, `checkpointSummary.${payload.key}`);
    const arrayLengths =
      summary.arrayLengths === undefined
        ? undefined
        : record(summary.arrayLengths, `checkpointSummary.${payload.key}.arrayLengths`);
    const count = (key: string) =>
      arrayLengths?.[key] === undefined
        ? undefined
        : decodeCount(arrayLengths[key], `checkpointSummary.${payload.key}.${key}`);
    if (payload.key === 'externalPending' && summary.booleanValue !== undefined) {
      if (typeof summary.booleanValue !== 'boolean')
        throw new Error('任务检查点摘要字段无效：externalPending');
      result.externalPending = summary.booleanValue;
    } else if (payload.key === 'ocrRetries') {
      const value = count('items');
      if (value !== undefined) result.retryCount = value;
    } else if (payload.key === 'ocrWarnings') {
      const value = count('items');
      if (value !== undefined) result.warningCount = value;
    } else if (payload.key === 'ocrCleanup') {
      const removed = count('removed');
      const repairs = count('repairs');
      if (removed !== undefined) result.cleanupRemovedCount = removed;
      if (repairs !== undefined) result.cleanupRepairCount = repairs;
    } else if (payload.key === 'subtitleDeduplication') {
      const changes = count('changes');
      if (changes !== undefined) result.deduplicationChangeCount = changes;
    } else if (payload.key === 'subtitleWordVotes') {
      const changes = count('changes');
      if (changes !== undefined) result.wordVoteChangeCount = changes;
    }
  }
  return result;
}

function decodeProgress(value: unknown): TaskProgress | undefined {
  if (value === undefined) return undefined;
  const source = record(value, 'progress');
  if (!Array.isArray(source.steps)) throw new Error('任务进度字段无效：steps');
  return {
    runId: decodeNonemptyString(source.runId, 'progress.runId'),
    startedAt: decodeTimestamp(source.startedAt, 'progress.startedAt'),
    updatedAt: decodeTimestamp(source.updatedAt, 'progress.updatedAt'),
    currentStepKey: decodeNonemptyString(source.currentStepKey, 'progress.currentStepKey'),
    steps: source.steps.map(decodeProgressStep),
  };
}

function decodeProgressStep(value: unknown): TaskProgressStep {
  const source = record(value, 'progress step');
  const status = decodeProgressStatus(source.status);
  const result: TaskProgressStep = {
    key: decodeNonemptyString(source.key, 'progress step key'),
    label: decodeString(source.label, 'progress step label'),
    status,
    startedAt: decodeTimestamp(source.startedAt, 'progress step startedAt'),
    updatedAt: decodeTimestamp(source.updatedAt, 'progress step updatedAt'),
  };
  for (const key of ['finishedAt', 'detail', 'unitLabel'] as const) {
    if (source[key] !== undefined) result[key] = decodeString(source[key], `progress step ${key}`);
  }
  if (source.unit !== undefined) result.unit = decodeProgressUnit(source.unit);
  for (const key of ['completedUnits', 'totalUnits'] as const) {
    if (source[key] !== undefined)
      result[key] = decodeNonnegativeNumber(source[key], `progress step ${key}`);
  }
  for (const key of [
    'processedMs',
    'durationMs',
    'matchedWords',
    'totalWords',
    'matchedSegments',
    'totalSegments',
  ] as const) {
    if (source[key] !== undefined) result[key] = decodeCount(source[key], `progress step ${key}`);
  }
  if (source.measuredProgress !== undefined) {
    if (
      typeof source.measuredProgress !== 'number' ||
      !Number.isFinite(source.measuredProgress) ||
      source.measuredProgress < 0 ||
      source.measuredProgress > 1
    )
      throw new Error('任务进度字段无效：measuredProgress');
    result.measuredProgress = source.measuredProgress;
  }
  return result;
}

function decodeProgressUnit(value: unknown): TaskProgressStepUnit {
  if (value === 'bytes' || value === 'seconds' || value === 'count') return value;
  throw new Error('任务进度字段无效：unit');
}

function decodeStatus(value: unknown): TaskStatus {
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
      throw new Error('任务状态字段无效');
  }
}

function decodeProgressStatus(value: unknown): TaskProgressStepStatus {
  switch (value) {
    case 'running':
    case 'completed':
    case 'warning':
    case 'failed':
    case 'cancelled':
    case 'skipped':
      return value;
    default:
      throw new Error('任务进度状态字段无效');
  }
}

function decodeShape(value: unknown): TaskOutputSummary['shape'] {
  switch (value) {
    case 'object':
    case 'array':
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
      return value;
    default:
      throw new Error('任务输出摘要类型无效');
  }
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`任务元数据字段无效：${name}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`任务元数据字段无效：${name}`);
  return value;
}

function decodeNonemptyString(value: unknown, name: string): string {
  const result = decodeString(value, name);
  if (!result) throw new Error(`任务元数据字段无效：${name}`);
  return result;
}

function decodeCount(value: unknown, name: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < minimum)
    throw new Error(`任务元数据计数无效：${name}`);
  return value;
}

function decodeNonnegativeNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error(`任务进度数值无效：${name}`);
  return value;
}

function decodeTimestamp(value: unknown, name: string): string {
  const result = decodeString(value, name);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`任务时间字段无效：${name}`);
  return result;
}
