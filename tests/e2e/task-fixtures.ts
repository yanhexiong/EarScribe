import {
  parseTaskInputSummary,
  taskOutputSummaryArrays,
  taskOutputSummaryFields,
  type TaskCheckpointSummary,
  type TaskDetail,
  type TaskSummary,
} from '@listening/contracts';

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function scalar(value: unknown): string | number | boolean | null | undefined {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
    return value;
  return undefined;
}

function shape(value: unknown): 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  return 'boolean';
}

export function taskSummary(task: TaskDetail): TaskSummary {
  const inputSummary = parseTaskInputSummary(task.input);

  const rawOutput = task.output;
  const outputObject = isObjectRecord(rawOutput) ? rawOutput : null;
  let outputSummary: TaskSummary['outputSummary'];
  if (rawOutput !== undefined) {
    const fields: NonNullable<TaskSummary['outputSummary']>['fields'] = {};
    const arrayLengths: NonNullable<TaskSummary['outputSummary']>['arrayLengths'] = {};
    for (const field of taskOutputSummaryFields) {
      const value = scalar(outputObject ? Reflect.get(outputObject, field) : undefined);
      if (value !== undefined) fields[field] = value;
    }
    for (const field of taskOutputSummaryArrays) {
      const value = outputObject ? Reflect.get(outputObject, field) : undefined;
      if (Array.isArray(value)) arrayLengths[field] = value.length;
    }
    outputSummary = {
      shape: shape(rawOutput),
      byteLength: new TextEncoder().encode(JSON.stringify(rawOutput)).byteLength,
      ...(Object.keys(fields).length ? { fields } : {}),
      ...(Object.keys(arrayLengths).length ? { arrayLengths } : {}),
    };
  }

  const checkpointSummary: TaskCheckpointSummary = {};
  const externalPending = Reflect.get(task.checkpoints, 'externalPending');
  const retries = Reflect.get(task.checkpoints, 'ocrRetries');
  const warnings = Reflect.get(task.checkpoints, 'ocrWarnings');
  const cleanup = Reflect.get(task.checkpoints, 'ocrCleanup');
  const deduplication = Reflect.get(task.checkpoints, 'subtitleDeduplication');
  const wordVotes = Reflect.get(task.checkpoints, 'subtitleWordVotes');
  if (typeof externalPending === 'boolean') checkpointSummary.externalPending = externalPending;
  if (Array.isArray(retries)) checkpointSummary.retryCount = retries.length;
  if (Array.isArray(warnings)) checkpointSummary.warningCount = warnings.length;
  if (isObjectRecord(cleanup)) {
    const removed = Reflect.get(cleanup, 'removed');
    const repairs = Reflect.get(cleanup, 'repairs');
    if (Array.isArray(removed)) checkpointSummary.cleanupRemovedCount = removed.length;
    if (Array.isArray(repairs)) checkpointSummary.cleanupRepairCount = repairs.length;
  }
  if (isObjectRecord(deduplication)) {
    const changes = Reflect.get(deduplication, 'changes');
    if (Array.isArray(changes)) checkpointSummary.deduplicationChangeCount = changes.length;
  }
  if (isObjectRecord(wordVotes)) {
    const changes = Reflect.get(wordVotes, 'changes');
    if (Array.isArray(changes)) checkpointSummary.wordVoteChangeCount = changes.length;
  }

  return {
    id: task.id,
    type: task.type,
    status: task.status,
    stage: task.stage,
    ...(task.error ? { error: task.error } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.leaseUntil ? { leaseUntil: task.leaseUntil } : {}),
    ...(task.runId ? { runId: task.runId } : {}),
    attempts: task.attempts,
    ...(task.nextRunAt ? { nextRunAt: task.nextRunAt } : {}),
    ...(task.progress ? { progress: task.progress } : {}),
    runAttempt: task.runAttempt,
    inputVersion: task.inputVersion,
    historyCount: task.history.length,
    inputSummary,
    ...(outputSummary ? { outputSummary } : {}),
    checkpointSummary,
  };
}

export function taskReadRoute(taskId: string) {
  const pathname = '/api/v1/jobs/' + encodeURIComponent(taskId);
  return (url: URL) =>
    url.pathname === pathname && (url.search === '' || url.search === '?view=summary');
}
