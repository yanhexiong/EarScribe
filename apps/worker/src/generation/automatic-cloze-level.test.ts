import { expect, it, vi } from 'vitest';
import type { ClozeLevelView } from '@listening/contracts';
import type { Job } from '@listening/runtime';
import {
  automaticClozeLevelSnapshot,
  automaticLevelGenerationSettings,
} from './automatic-cloze-level.js';

const level: ClozeLevelView = {
  level: 0.46,
  step: 5,
  basis: { sessions: 12, blanks: 86, updatedAt: '2026-11-01T00:00:00Z' },
  history: [],
};

it('snapshots automatic evidence difficulty at task start and checkpoints its basis', () => {
  const checkpoint = vi.fn();
  const result = automaticClozeLevelSnapshot(
    job({ type: 'generate', input: { selector: 'evidence' } }),
    () => level,
    checkpoint,
  );

  expect(result).toEqual({ level: 0.46, basis: { sessions: 12, blanks: 86 } });
  expect(checkpoint).toHaveBeenCalledExactlyOnceWith('automaticClozeLevel', result);
  expect(automaticLevelGenerationSettings(result!)).toEqual({
    selector: 'evidence',
    difficulty: 'auto',
    level: 0.46,
    levelBasis: { sessions: 12, blanks: 86 },
  });
});

it('reuses a saved level when the task retries after an alignment checkpoint', () => {
  const checkpoint = vi.fn();
  const readLevel = vi.fn(() => level);
  const result = automaticClozeLevelSnapshot(
    job({
      type: 'generate',
      input: { selector: 'evidence' },
      checkpoints: {
        alignedRevisionId: 'revision-1',
        automaticClozeLevel: { level: 0.3, basis: { sessions: 10, blanks: 70 } },
      },
    }),
    readLevel,
    checkpoint,
  );

  expect(result).toEqual({ level: 0.3, basis: { sessions: 10, blanks: 70 } });
  expect(readLevel).not.toHaveBeenCalled();
  expect(checkpoint).not.toHaveBeenCalled();
});

it.each(['easy', 'medium', 'hard'] as const)(
  'keeps legacy %s difficulty independent of learner-level checkpoints',
  (difficulty) => {
    const readLevel = vi.fn(() => level);
    const checkpoint = vi.fn();
    expect(
      automaticClozeLevelSnapshot(
        job({ type: 'generate', input: { selector: 'evidence', difficulty } }),
        readLevel,
        checkpoint,
      ),
    ).toBeUndefined();
    expect(readLevel).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  },
);

it('does not snapshot rule selection', () => {
  const readLevel = vi.fn(() => level);
  expect(
    automaticClozeLevelSnapshot(
      job({ type: 'generate', input: { selector: 'rules' } }),
      readLevel,
      vi.fn(),
    ),
  ).toBeUndefined();
  expect(readLevel).not.toHaveBeenCalled();
});

function job(overrides: Record<string, unknown>): Job {
  return {
    id: 'job-1',
    type: 'generate',
    input: { materialId: 'material-1' },
    inputVersion: 1,
    status: 'running',
    stage: '生成中',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    attempts: 1,
    runAttempt: 1,
    checkpoints: {},
    history: [],
    events: [],
    ...overrides,
  } as Job;
}
