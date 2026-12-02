import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareSubtitleKeyframes } from './subtitle-keyframe-plan.js';
import type { Runtime, Job } from '@listening/runtime';

const mocks = vi.hoisted(() => ({
  videoFrameBatch: vi.fn(),
  changedAt: null as Set<number> | null,
}));

vi.mock('@listening/runtime', () => ({
  videoFrameBatch: mocks.videoFrameBatch,
  SUBTITLE_KEYFRAME_ALGORITHM: 'fixture-keyframe-algorithm',
  SubtitleChangeDetector: class {
    accept(bytes: Buffer) {
      return { changed: mocks.changedAt ? mocks.changedAt.has(Number(bytes.toString())) : true };
    }
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  mocks.changedAt = null;
});

it('selects a full video in 32-frame crop batches and checkpoints after scanning', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subtitle-keyframe-plan-'));
  try {
    mocks.videoFrameBatch.mockImplementation(async (_runtime, _id, times: number[]) =>
      times.map((atMs) => Buffer.from(String(atMs))),
    );
    let savedPlan: unknown;
    const checkpoint = vi.fn((_jobId, _key, value) => {
      savedPlan = value;
    });
    const assertLease = vi.fn();
    const runtime = {
      dir,
      jobs: { getCheckpoint: vi.fn(() => savedPlan), checkpoint, assertLease },
    } as unknown as Runtime;
    const job = { id: 'job', runId: 'run' } as Job;
    const progress = vi.fn();
    const options = {
      materialId: 'material',
      videoKey: 'video.mp4',
      start: 0,
      end: 10_000,
      step: 125,
      region: { top: 0.72, bottom: 1, left: 0, right: 1 },
      width: 960,
      threshold: 0.06,
      maxReuseMs: 2500,
      signal: new AbortController().signal,
      progress,
    };
    const prepared = await prepareSubtitleKeyframes(runtime, job, options);
    const plan = prepared.plan;

    expect(prepared.reused).toBe(false);
    expect(mocks.videoFrameBatch.mock.calls.map((call) => call[2].length)).toEqual([32, 32, 16]);
    expect(mocks.videoFrameBatch.mock.calls[0]?.[2]).toEqual(
      Array.from({ length: 32 }, (_, index) => index * 125),
    );
    expect(mocks.videoFrameBatch.mock.calls[2]?.[2].at(-1)).toBe(9875);
    expect(plan.frameCount).toBe(80);
    expect(plan.entries).toHaveLength(80);
    expect(plan.entries[0]).toMatchObject({
      atMs: 0,
      startIndex: 0,
      endIndex: 1,
      visualGroupStartMs: 0,
    });
    expect(plan.entries.at(-1)).toMatchObject({
      atMs: 9875,
      startIndex: 79,
      endIndex: 80,
      visualGroupStartMs: 9875,
    });
    expect(progress.mock.calls).toEqual([
      [32, 80],
      [64, 80],
      [80, 80],
    ]);
    expect(assertLease).toHaveBeenCalledTimes(3);
    expect(checkpoint).toHaveBeenCalledOnce();
    expect(savedPlan).not.toHaveProperty('reused');

    const resumedProgress = vi.fn();
    const resumed = await prepareSubtitleKeyframes(runtime, job, {
      ...options,
      progress: resumedProgress,
    });
    expect(resumed).toEqual({ plan, reused: true, backpressureMs: 0 });
    expect(resumedProgress).toHaveBeenCalledWith(80, 80);
    expect(mocks.videoFrameBatch).toHaveBeenCalledTimes(3);
    expect(checkpoint).toHaveBeenCalledOnce();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('emits only keyframes with a finalized following boundary while scanning continues', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subtitle-keyframe-stream-'));
  try {
    mocks.changedAt = new Set([0, 39]);
    mocks.videoFrameBatch.mockImplementation(async (_runtime, _id, times: number[]) =>
      times.map((atMs) => Buffer.from(String(Math.round(atMs / 125)))),
    );
    const checkpoint = vi.fn();
    const runtime = {
      dir,
      jobs: { getCheckpoint: vi.fn(), checkpoint, assertLease: vi.fn() },
    } as unknown as Runtime;
    const job = { id: 'job', runId: 'run' } as Job;
    const emitted: Array<[number, number]> = [];
    const options = {
      materialId: 'material',
      videoKey: 'video.mp4',
      start: 0,
      end: 10_000,
      step: 125,
      region: { top: 0.72, bottom: 1, left: 0, right: 1 },
      width: 960,
      threshold: 0.06,
      signal: new AbortController().signal,
      progress: () => {},
      onEntry: async (entry: { endIndex: number }) => {
        emitted.push([entry.endIndex, mocks.videoFrameBatch.mock.calls.length]);
      },
    };

    const prepared = await prepareSubtitleKeyframes(runtime, job, options);

    expect(prepared.plan.entries).toHaveLength(2);
    expect(prepared.plan.entries.map((entry) => entry.endIndex)).toEqual([39, 80]);
    expect(emitted).toEqual([
      [39, 2],
      [80, 3],
    ]);
    expect(checkpoint).toHaveBeenCalledOnce();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
