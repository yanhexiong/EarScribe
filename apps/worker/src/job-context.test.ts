import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job, Runtime } from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { createJobContext, type JobContextOperations } from './job-context.js';
import { defaultAdapters } from './worker-adapters.js';
import { getJobHandler, isJobType } from './job-handlers.js';

let runtime: Runtime;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-job-context-'));
  runtime = await createRuntime(dir);
});

afterEach(async () => {
  runtime?.store.close();
  await rm(dir, { recursive: true, force: true });
});

function createOperations(job: Job, onCheckpoint = vi.fn()): JobContextOperations {
  return {
    stopRequested: () => false,
    checkpoint: (key, value) => {
      job.checkpoints[key] = value;
      onCheckpoint(key, value);
    },
    progress: () => undefined,
    finishStep: () => undefined,
    finishCurrentProgress: () => undefined,
    external: <T>(_step: string, operation: () => Promise<T>) => operation(),
    onSuccess: () => undefined,
  };
}

describe('worker job context', () => {
  it('does not load or checkpoint configuration until a handler asks for it', () => {
    const job = runtime.jobs.enqueue('source_refresh', {});
    const checkpoint = vi.fn();
    const context = createJobContext(
      runtime,
      defaultAdapters(dir),
      job,
      createOperations(job, checkpoint),
    );

    context.authoringProgress();

    expect(checkpoint).not.toHaveBeenCalled();
    expect(job.checkpoints).toEqual({});
  });

  it('resolves and checkpoints the shared material options only when requested', () => {
    const job = runtime.jobs.enqueue('process_text', {});
    const checkpoint = vi.fn();
    const context = createJobContext(
      runtime,
      defaultAdapters(dir),
      job,
      createOperations(job, checkpoint),
    );

    const options = context.materialProcessingOptions();

    expect(options).toMatchObject({ splitOnCommas: true, maxSentenceWords: 25 });
    expect(checkpoint.mock.calls.map(([key]) => key)).toEqual([
      'textProcessingConfig',
      'materialProcessingOptions',
    ]);
    expect(context.materialProcessingConfig()).toMatchObject(options);
    expect(checkpoint).toHaveBeenCalledTimes(2);
  });

  it('keeps the task type registry exhaustive while rejecting unknown persisted strings', () => {
    expect(isJobType('generate')).toBe(true);
    expect(isJobType('future_task_type')).toBe(false);
    expect(() => getJobHandler('future_task_type')).toThrow('不支持的任务类型');
  });
});
