import {
  createEmptyState,
  type AppState,
  type SubmitAttemptInput,
  type SubmitAttemptResult,
  type StateQuery,
  type UnitOfWork,
} from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { MemoryUnitOfWork } from '../src/testing/memory-unit-of-work.js';
import { submitDictationAttempt } from '../src/dictation-submission.js';

const timestamp = '2026-10-30T00:00:00.000Z';
const input: SubmitAttemptInput = {
  sessionId: 'session-1',
  segmentId: 'segment-1',
  submissionId: 'submission-1',
  answersByBlank: { 'blank-1': 'dogs' },
};

function initialState(): AppState {
  return createEmptyState({ id: 'local', timeZone: 'Asia/Shanghai', createdAt: timestamp });
}

function attempt(id: string, submissionId: string) {
  return {
    id,
    learnerId: 'local',
    sessionId: input.sessionId,
    exerciseVersionId: 'version-1',
    segmentId: input.segmentId,
    submissionId,
    answersByBlank: { 'blank-1': 'dogs' },
    skippedBlankIds: [],
    outcomes: [
      {
        blankId: 'blank-1',
        answer: 'dogs',
        state: 'answered' as const,
        expectedAnswer: 'dogs',
        isCorrect: true,
      },
    ],
    submittedBlankCount: 1,
    correctBlankCount: 1,
    wrongBlankCount: 0,
    submittedAt: timestamp,
  };
}

function unitOfWork(initial: AppState, scopes: unknown[]): UnitOfWork {
  const memory = new MemoryUnitOfWork(initial);
  return {
    read: () => memory.readFullSnapshot(),
    run: (operation) => memory.run(operation),
    runProjected<Mutation, Result>(
      operation: (state: AppState) => Mutation,
      scope: StateQuery,
      project: (mutation: Mutation) => Result,
    ) {
      scopes.push(scope);
      return memory.runProjected(operation, scope, project);
    },
  };
}

function mutationFor(
  state: AppState,
  current: SubmitAttemptInput,
): Omit<SubmitAttemptResult, 'errorGroups'> {
  const replay = state.attempts.find((entry) => entry.submissionId === current.submissionId);
  if (replay)
    return {
      attempt: replay,
      outcomes: replay.outcomes,
      observations: [],
      idempotentReplay: true,
    };
  const submitted = attempt(`attempt-${state.attempts.length + 1}`, current.submissionId);
  state.attempts.push(submitted);
  return {
    attempt: submitted,
    outcomes: submitted.outcomes,
    observations: [],
    idempotentReplay: false,
  };
}

describe('dictation response projection', () => {
  it('does not load learner history for the submit response or its receipt replay', () => {
    const scopes: unknown[] = [];
    const uow = unitOfWork(initialState(), scopes);
    const resultFor = (submissionInput: SubmitAttemptInput) =>
      submitDictationAttempt({
        unitOfWork: uow,
        learnerId: 'local',
        input: submissionInput,
        mutate: (state) => mutationFor(state, submissionInput),
      });

    const first = resultFor(input);
    const replay = resultFor(input);

    expect(first.errorGroups).toEqual([]);
    expect(first.idempotentReplay).toBe(false);
    expect(replay).toMatchObject({ idempotentReplay: true, errorGroups: [] });
    expect(scopes).toEqual([
      {
        aggregate: 'sessionSubmission',
        id: 'session-1',
        learnerId: 'local',
        receipt: { operation: 'dictation.submit', submissionId: 'submission-1' },
        includeHistory: false,
      },
      {
        aggregate: 'sessionSubmission',
        id: 'session-1',
        learnerId: 'local',
        receipt: { operation: 'dictation.submit', submissionId: 'submission-1' },
        includeHistory: false,
      },
    ]);
  });

  it('preserves transaction rollback if the attempt mutation fails', () => {
    const scopes: unknown[] = [];
    const uow = unitOfWork(initialState(), scopes);

    expect(() =>
      submitDictationAttempt({
        unitOfWork: uow,
        learnerId: 'local',
        input,
        mutate: (state) => {
          state.attempts.push(attempt('will-rollback', input.submissionId));
          throw new Error('mutation failed');
        },
      }),
    ).toThrow('mutation failed');
    expect(uow.read({ aggregate: 'creation', learnerId: 'local' }).attempts).toEqual([]);
  });
});
