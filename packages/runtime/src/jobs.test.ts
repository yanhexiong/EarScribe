import { describe, expect, it } from 'vitest';
import { SqliteStore } from '@listening/storage';
import { JobQueue } from './jobs.js';
it('claims once, keeps checkpoints, supports cancellation and explicit retry', () => {
  const store = new SqliteStore(':memory:', () => ({}));
  try {
    const queue = new JobQueue(store);
    const job = queue.enqueue('test', {});
    expect(queue.claim()?.id).toBe(job.id);
    expect(queue.claim()).toBeUndefined();
    queue.checkpoint(job.id, 'download', { mediaId: 'm' });
    queue.cancel(job.id);
    queue.update(job.id, { status: 'succeeded' });
    expect(queue.get(job.id)?.status).toBe('cancelled');
    queue.retry(job.id);
    expect(queue.claim()?.checkpoints.download).toEqual({ mediaId: 'm' });
  } finally {
    store.close();
  }
});
it('does not silently replay an ambiguous paid request after worker loss', () => {
  const store = new SqliteStore(':memory:', () => ({}));
  try {
    const queue = new JobQueue(store);
    const job = queue.enqueue('generate', {});
    queue.claim();
    queue.checkpoint(job.id, 'externalPending', true);
    queue.update(job.id, { leaseUntil: '2000-01-01T00:00:00.000Z' });
    expect(queue.claim()).toBeUndefined();
    expect(queue.get(job.id)?.status).toBe('failed');
    expect(queue.get(job.id)?.error).toContain('费用');
  } finally {
    store.close();
  }
});
it('keeps the current key when a completed earlier progress step runs again', () => {
  const store = new SqliteStore(':memory:', () => ({}));
  try {
    const queue = new JobQueue(store);
    const job = queue.enqueue('align', {});
    const run = queue.claim()!;
    const at = new Date().toISOString();
    queue.updateProgress(
      job.id,
      {
        progress: {
          runId: run.runId!,
          startedAt: at,
          updatedAt: at,
          currentStepKey: 'save-alignment',
          steps: [
            {
              key: 'prepare-audio',
              label: '准备音频',
              status: 'completed',
              startedAt: at,
              updatedAt: at,
              finishedAt: at,
            },
            {
              key: 'save-alignment',
              label: '保存对齐',
              status: 'completed',
              startedAt: at,
              updatedAt: at,
              finishedAt: at,
            },
          ],
        },
      },
      run.runId!,
    );
    const current = queue.getProgress(job.id)!;
    queue.updateProgress(
      job.id,
      {
        progress: {
          ...current,
          updatedAt: new Date(Date.now() + 1).toISOString(),
          currentStepKey: 'prepare-audio',
          steps: current.steps.map((step) =>
            step.key === 'prepare-audio'
              ? { ...step, updatedAt: new Date(Date.now() + 1).toISOString() }
              : step,
          ),
        },
      },
      run.runId!,
    );
    queue.update(job.id, { status: 'succeeded' }, run.runId);

    expect(queue.getProgress(job.id)?.currentStepKey).toBe('prepare-audio');
  } finally {
    store.close();
  }
});
it('fences a cancelled runner after an immediate retry and retains review status', () => {
  const store = new SqliteStore(':memory:', () => ({}));
  try {
    const queue = new JobQueue(store);
    const job = queue.enqueue('generate', {});
    const first = queue.claim()!;
    queue.cancel(job.id);
    queue.retry(job.id);
    const second = queue.claim()!;
    expect(second.runId).not.toBe(first.runId);
    expect(() => queue.checkpoint(job.id, 'output', 'stale', first.runId)).toThrow('失效');
    expect(() => queue.update(job.id, { status: 'succeeded' }, first.runId)).toThrow('失效');
    queue.heartbeat(job.id, first.runId!);
    expect(queue.get(job.id)?.runId).toBe(second.runId);
    queue.update(job.id, { status: 'needs_review' }, second.runId);
    expect(() => queue.retry(job.id)).toThrow('不能重试');
    expect(queue.get(job.id)?.status).toBe('needs_review');
  } finally {
    store.close();
  }
});

describe('task lifecycle history', () => {
  it('records each input snapshot and preserves aggregate attempts across retries', () => {
    const store = new SqliteStore(':memory:', () => ({}));
    try {
      const queue = new JobQueue(store);
      const draft = queue.createDraft('url_import', {
        url: 'https://one.example.test',
        title: 'One',
      });
      expect(draft.status).toBe('draft');
      expect(queue.claim()).toBeUndefined();

      queue.start(draft.id);
      const first = queue.claim()!;
      expect(first.runAttempt).toBe(1);
      queue.update(draft.id, { status: 'failed', error: 'resolver timeout' }, first.runId);
      expect(queue.get(draft.id)?.error).toBe('resolver timeout');

      const edited = queue.restart(draft.id, {
        input: { url: 'https://two.example.test', title: 'Two' },
        expectedVersion: 1,
      });
      expect(edited.status).toBe('queued');
      expect(edited.inputVersion).toBe(2);
      expect(edited.input.url).toBe('https://two.example.test');
      expect(edited.error).toBeUndefined();

      const second = queue.claim()!;
      expect(second.attempts).toBe(2);
      expect(second.runAttempt).toBe(1);
      expect(second.history).toHaveLength(2);
      expect(second.history[0]).toMatchObject({
        attempt: 1,
        status: 'failed',
        error: 'resolver timeout',
        input: { url: 'https://one.example.test', title: 'One' },
      });
      expect(second.history[1]).toMatchObject({
        attempt: 2,
        status: 'running',
        input: { url: 'https://two.example.test', title: 'Two' },
      });
      queue.update(
        draft.id,
        { status: 'succeeded', output: { materialId: 'material-new' } },
        second.runId,
      );
      expect(queue.get(draft.id)).toMatchObject({ status: 'succeeded', attempts: 2 });
      expect(queue.get(draft.id)?.error).toBeUndefined();
      expect(queue.get(draft.id)?.history[1]).toMatchObject({
        status: 'succeeded',
        finishedAt: expect.any(String),
      });
    } finally {
      store.close();
    }
  });

  it('keeps the automatic retry budget per explicit start cycle and cumulative attempts overall', () => {
    const store = new SqliteStore(':memory:', () => ({}));
    try {
      const queue = new JobQueue(store);
      const job = queue.enqueue('url_import', { url: 'https://example.test' });
      const first = queue.claim()!;
      queue.update(
        job.id,
        {
          status: 'queued',
          stage: '等待自动重试',
          error: 'temporary timeout',
          nextRunAt: '2000-01-01T00:00:00.000Z',
        },
        first.runId,
      );
      const second = queue.claim()!;
      expect(second).toMatchObject({ attempts: 2, runAttempt: 2 });
      expect(second.history[0]).toMatchObject({ status: 'failed', error: 'temporary timeout' });

      queue.update(job.id, { status: 'failed', error: 'network unavailable' }, second.runId);
      const retried = queue.retry(job.id);
      expect(retried).toMatchObject({ attempts: 2, runAttempt: 0 });
      const nextCycle = queue.claim()!;
      expect(nextCycle).toMatchObject({ attempts: 3, runAttempt: 1 });
    } finally {
      store.close();
    }
  });

  it('clears output and checkpoints on parameter edit, rejects stale versions, and fences removed workers', () => {
    const store = new SqliteStore(':memory:', () => ({}));
    try {
      const queue = new JobQueue(store);
      const job = queue.enqueue('local_import', {
        title: 'Draft title',
        format: 'auto',
        mediaUpload: 'asset-private-id',
      });
      const first = queue.claim()!;
      queue.checkpoint(job.id, 'parsed', { revisionId: 'old-revision' }, first.runId);
      queue.update(job.id, { output: { materialId: 'already-created' } }, first.runId);

      expect(() => queue.updateInput(job.id, { title: 'Edited' }, 1)).toThrow('处理中');
      queue.stop(job.id);
      const edited = queue.updateInput(job.id, { title: 'Edited' }, 1);
      expect(edited.status).toBe('draft');
      expect(edited.input).toMatchObject({ title: 'Edited', mediaUpload: 'asset-private-id' });
      expect(edited.checkpoints).toEqual({});
      expect(edited.output).toBeUndefined();
      expect(edited.history[0].status).toBe('cancelled');
      expect(() => queue.updateInput(job.id, { title: 'Stale' }, 1)).toThrow(
        '参数已被其他操作修改',
      );

      queue.start(job.id);
      const second = queue.claim()!;
      const removed = queue.remove(job.id);
      expect(removed.stage).toBe('已删除');
      expect(queue.get(job.id)).toBeUndefined();
      expect(() => queue.assertActive(job.id, second.runId)).toThrow('失效');
      expect(() => queue.update(job.id, { status: 'succeeded' }, second.runId)).toThrow('失效');
    } finally {
      store.close();
    }
  });
});

it('updates progress and heartbeat without decoding checkpoints, preserving them across cancellation and restart', () => {
  const store = new SqliteStore(':memory:', () => ({}));
  try {
    const q = new JobQueue(store);
    const j = q.enqueue('test', {});
    const run = q.claim()!;
    const evidence = { text: 'observed'.repeat(10000), values: [1, 2, 3] };
    q.checkpoint(j.id, 'ocr', evidence, run.runId);
    const output = { materialId: 'material-one', text: 'final result '.repeat(10000) };
    q.update(j.id, { output }, run.runId);
    const now = new Date().toISOString();
    const progress = {
      runId: run.runId!,
      startedAt: now,
      updatedAt: now,
      currentStepKey: 'frames',
      steps: [],
    };
    q.updateProgress(j.id, { stage: 'frames', progress }, run.runId!);
    q.heartbeat(j.id, run.runId!);
    expect(q.getProgress(j.id)).toEqual(progress);
    expect(q.get(j.id)?.output).toEqual(output);
    expect(q.get(j.id)?.checkpoints.ocr).toEqual(evidence);
    q.setCheckpoints(
      j.id,
      { externalPending: false, relatedResult: { id: 'result-one' } },
      run.runId,
    );
    expect(q.getCheckpoint(j.id, 'relatedResult')).toEqual({ id: 'result-one' });
    expect(q.getCheckpoint(j.id, 'ocr')).toEqual(evidence);
    expect(q.get(j.id)?.output).toEqual(output);
    q.checkpoint(j.id, 'ocr-frames-rapidocr-v3.4:en-$[0]-8', [{ text: 'a "quote"' }], run.runId);
    q.checkpoint(j.id, 'odd"key', 'kept', run.runId);
    q.checkpoint(j.id, 'flag', false, run.runId);
    expect(q.getCheckpoint(j.id, 'ocr-frames-rapidocr-v3.4:en-$[0]-8')).toEqual([
      { text: 'a "quote"' },
    ]);
    expect(q.getCheckpoint(j.id, 'odd"key')).toBe('kept');
    expect(q.getCheckpoint(j.id, 'flag')).toBe(false);
    expect(q.getCheckpoint(j.id, 'missing')).toBeUndefined();
    expect(q.get(j.id)?.checkpoints.ocr).toEqual(evidence);
    expect(q.getProgress(j.id)).toEqual(progress);
    q.updateProgress(j.id, { progress: undefined }, run.runId!);
    expect(q.getProgress(j.id)).toBeUndefined();
    q.cancel(j.id);
    expect(() => q.assertLease(j.id, run.runId)).toThrow();
    expect(() => q.updateProgress(j.id, { stage: 'stale' }, run.runId!)).toThrow();
    q.retry(j.id);
    const next = q.claim()!;
    expect(next.checkpoints.ocr).toEqual(evidence);
    expect(() => q.updateProgress(j.id, { stage: 'stale' }, run.runId!)).toThrow();
    expect(q.get(j.id)?.stage).not.toBe('stale');
  } finally {
    store.close();
  }
});

it('lists safe output identifiers and counts without copying output text', () => {
  const store = new SqliteStore(':memory:', () => ({}));
  try {
    const queue = new JobQueue(store);
    const job = queue.enqueue('source_refresh', { sourceId: 'source-one' });
    const run = queue.claim()!;
    const text = 'large private result '.repeat(10000);
    queue.update(
      job.id,
      { status: 'succeeded', output: { sourceId: 'source-one', count: 17, text } },
      run.runId,
    );

    const summary = queue.getSummary(job.id);
    expect(summary?.outputSummary?.fields).toEqual({ sourceId: 'source-one', count: 17 });
    expect(JSON.stringify(summary)).not.toContain(text);
    expect(summary).not.toHaveProperty('output');
  } finally {
    store.close();
  }
});
