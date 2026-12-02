import {
  isJsonRecord,
  isNonnegativeInteger,
  isPositiveInteger,
  requireArray,
  requireNonemptyString,
  requireNonnegativeInteger,
  requireRecord,
  requireTaskStatus,
  type JsonRecord,
} from './record-json.js';

/** Runs only while migrating pre-normalized task JSON into the current schema. */
export function normalizeLegacyJob(value: unknown): JsonRecord {
  const source = requireRecord(value, '旧任务记录');
  const id = requireNonemptyString(source.id, '旧任务 ID');
  const status = requireTaskStatus(source.status);
  const attempts = requireNonnegativeInteger(source.attempts, '旧任务 attempts');
  const createdAt = requireNonemptyString(source.createdAt, '旧任务 createdAt');
  const updatedAt = requireNonemptyString(source.updatedAt, '旧任务 updatedAt');
  const input = requireRecord(source.input, '旧任务 input');
  const result: JsonRecord = { ...source };

  if (result.inputVersion === undefined) result.inputVersion = 1;
  else if (!isPositiveInteger(result.inputVersion)) throw new Error('旧任务 inputVersion 无效');

  if (result.runAttempt === undefined)
    result.runAttempt = status === 'queued' || status === 'running' ? Math.min(2, attempts) : 0;
  else if (!isNonnegativeInteger(result.runAttempt)) throw new Error('旧任务 runAttempt 无效');

  if (result.events === undefined) result.events = [];
  else if (!Array.isArray(result.events)) throw new Error('旧任务 events 必须是数组');

  if (result.history === undefined) result.history = [];
  else if (!Array.isArray(result.history)) throw new Error('旧任务 history 必须是数组');

  if (result.checkpoints === undefined) result.checkpoints = {};
  else if (!isJsonRecord(result.checkpoints)) throw new Error('旧任务 checkpoints 必须是对象');

  if (status === 'succeeded' || status === 'needs_review') {
    const staleError = result.error;
    const history = requireArray(result.history, '旧任务 history');
    if (
      typeof staleError === 'string' &&
      !history.some((run) => isJsonRecord(run) && run.error === staleError)
    ) {
      result.history = [
        ...history,
        {
          runId: `legacy-${id}`,
          attempt: Math.max(1, attempts),
          input: structuredClone(input),
          status: 'failed',
          stage: '历史错误',
          error: staleError,
          startedAt: createdAt,
          updatedAt,
          finishedAt: updatedAt,
        },
      ];
      delete result.error;
    }
  }
  return result;
}
