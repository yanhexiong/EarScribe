import type {
  AppState,
  ErrorGroup,
  ErrorGroupQuery,
  SubmitAttemptInput,
  SubmitAttemptResult,
  StateQuery,
  UnitOfWork,
} from '@listening/contracts';

type AttemptMutation = Omit<SubmitAttemptResult, 'errorGroups'>;

export interface ErrorHistoryReadPort {
  getGroups(query: ErrorGroupQuery): ErrorGroup[];
  getGroupsForKeys?(learnerId: string, keys: readonly string[]): ErrorGroup[];
}

export interface DictationSubmissionOptions {
  unitOfWork: UnitOfWork;
  learnerId: string;
  input: SubmitAttemptInput;
  mutate(state: AppState): AttemptMutation;
}

/** Keeps dictation mutation atomic with its indexed response projection. */
export function submitDictationAttempt({
  unitOfWork,
  learnerId,
  input,
  mutate,
}: DictationSubmissionOptions): SubmitAttemptResult {
  const scope: StateQuery = {
    aggregate: 'sessionSubmission',
    id: input.sessionId,
    learnerId,
    receipt: { operation: 'dictation.submit', submissionId: input.submissionId },
    includeHistory: false,
  };

  return unitOfWork.runProjected(
    (state) => {
      const mutation = mutate(state);
      state.stateVersion += 1;
      return { mutation, errorGroups: [] };
    },
    scope,
    ({ mutation, errorGroups }) => ({ ...mutation, errorGroups }),
  );
}
