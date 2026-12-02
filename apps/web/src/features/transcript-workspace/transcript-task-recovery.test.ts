import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '@listening/contracts';
import { latestCompletedTranscriptTask } from './transcript-task-recovery';

function task(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 'task-1',
    type: 'subtitle_ocr',
    status: 'needs_review',
    stage: '已完成',
    createdAt: '2026-10-31T10:00:00.000Z',
    updatedAt: '2026-10-31T10:01:00.000Z',
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 1,
    inputSummary: { materialId: 'material-1' },
    outputSummary: {
      shape: 'object',
      byteLength: 0,
      fields: { materialId: 'material-1', revisionId: 'revision-1' },
    },
    checkpointSummary: {},
    ...overrides,
  };
}

describe('latestCompletedTranscriptTask', () => {
  it('returns only the newest completed transcript result', () => {
    const older = task({ id: 'older', updatedAt: '2026-10-31T10:01:00.000Z' });
    const newer = task({ id: 'newer', updatedAt: '2026-10-31T10:02:00.000Z' });

    expect(latestCompletedTranscriptTask([newer, older], 'material-1', null, null)?.id).toBe(
      'newer',
    );
  });

  it('does not revive older results when the newest result is selected or dismissed', () => {
    const older = task({ id: 'older', updatedAt: '2026-10-31T10:01:00.000Z' });
    const newer = task({
      id: 'newer',
      updatedAt: '2026-10-31T10:02:00.000Z',
      outputSummary: {
        shape: 'object',
        byteLength: 0,
        fields: { materialId: 'material-1', revisionId: 'revision-2' },
      },
    });

    expect(
      latestCompletedTranscriptTask([newer, older], 'material-1', 'revision-2', null),
    ).toBeNull();
    expect(latestCompletedTranscriptTask([newer, older], 'material-1', null, 'newer')).toBeNull();
  });

  it('ignores failed, cancelled, unrelated and non-transcription tasks', () => {
    const ignored = [
      task({ id: 'failed', status: 'failed' }),
      task({ id: 'cancelled', status: 'cancelled' }),
      task({ id: 'other-material', inputSummary: { materialId: 'material-2' } }),
      task({ id: 'cloze', type: 'cloze_generation' }),
      task({ id: 'plain-align', type: 'align', inputSummary: { materialId: 'material-1' } }),
    ];

    expect(latestCompletedTranscriptTask(ignored, 'material-1', null, null)).toBeNull();
  });

  it('recovers a transcription alignment task only when it transcribed text', () => {
    const transcribedTask = task({
      type: 'align',
      inputSummary: { materialId: 'material-1', transcribe: true },
    });

    expect(latestCompletedTranscriptTask([transcribedTask], 'material-1', null, null)?.id).toBe(
      'task-1',
    );
  });
});
