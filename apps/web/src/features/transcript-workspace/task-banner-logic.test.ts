import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '@listening/contracts';
import { formatTaskDuration, taskBannerProgress } from './task-banner-logic';

const now = Date.parse('2026-10-31T12:00:12.000Z');

function summary(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 'task-1',
    type: 'align',
    status: 'running',
    stage: '正在转写',
    createdAt: '2026-10-31T12:00:00.000Z',
    updatedAt: '2026-10-31T12:00:12.000Z',
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: { materialId: 'material-1' },
    checkpointSummary: {},
    progress: {
      runId: 'run-1',
      startedAt: '2026-10-31T12:00:00.000Z',
      updatedAt: '2026-10-31T12:00:12.000Z',
      currentStepKey: 'transcribe-1',
      steps: [
        {
          key: 'transcribe-1',
          label: '转写音频分块',
          status: 'running',
          startedAt: '2026-10-31T12:00:00.000Z',
          updatedAt: '2026-10-31T12:00:12.000Z',
          completedUnits: 1,
          totalUnits: 4,
          unitLabel: '分块',
        },
      ],
    },
    ...overrides,
  };
}

describe('task banner progress projection', () => {
  it('exposes one stage, one chunk count, ETA, and total elapsed time', () => {
    expect(taskBannerProgress(summary(), now)).toMatchObject({
      label: '转写音频分块',
      unitText: '分块 1/4',
      fraction: 0.25,
      elapsedMs: 12_000,
      estimatedRemainingMs: 36_000,
    });
    expect(formatTaskDuration(12_000)).toBe('0:12');
  });

  it('formats byte progress in MB and GB instead of raw byte counts', () => {
    const base = summary();
    const step = {
      ...base.progress!.steps[0]!,
      label: '下载模型',
      completedUnits: 319_884_519,
      totalUnits: 1_621_667_421,
      unit: 'bytes' as const,
      unitLabel: '字节',
    };
    const progress = taskBannerProgress(
      { ...base, progress: { ...base.progress!, steps: [step] } },
      now,
    );
    expect(progress.unitText).toBe('305 MB / 1.51 GB');
  });

  it('does not invent an ETA when progress has no measured fraction', () => {
    const task = summary();
    task.progress!.steps[0]!.completedUnits = undefined;
    task.progress!.steps[0]!.totalUnits = undefined;
    const view = taskBannerProgress(task, now);
    expect(view?.unitText).toBeNull();
    expect(view?.estimatedRemainingMs).toBeNull();
  });

  it('labels every queued job in plain Chinese even when stale progress exists', () => {
    expect(
      taskBannerProgress(
        summary({
          type: 'subtitle_ocr',
          status: 'queued',
          stage: '等待本地 CPU 资源',
        }),
        now,
      ).label,
    ).toBe('排队中');
  });
});
