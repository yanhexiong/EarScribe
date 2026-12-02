import type { StoredSegmentTranslation } from './authoring.js';
import type { EntityId, IsoDateTime, Learner } from './common.js';
import type { Blank, Exercise, ExerciseVersion } from './exercises.js';
import type {
  Attempt,
  AttemptCorrection,
  ErrorAnalysis,
  ErrorObservation,
  LearningItem,
  SessionDraft,
  StudySession,
} from './learning.js';
import type { LibraryState } from './library.js';
import type { Material, MaterialRevision, Segment } from './materials.js';
import type { ReviewAttempt, ReviewCard, ReviewEvent } from './review-state.js';
import type { StateQuery } from './state-query.js';

export type IdempotentOperation =
  | 'dictation.submit'
  | 'dictation.submit_unit'
  | 'dictation.correct'
  | 'review.answer'
  | 'review.grade';

/** Canonical request JSON is retained so a key reused with another payload conflicts. */
export interface IdempotencyReceipt {
  id: EntityId;
  operation: IdempotentOperation;
  submissionId: string;
  canonicalRequest: string;
  resultType: 'session' | 'attempt' | 'correction' | 'reviewAttempt' | 'reviewEvent';
  resultId: EntityId;
  createdAt: IsoDateTime;
}

/** Entirely serializable state; adapters may persist it in any transactional store. */
export interface AppState {
  translations?: StoredSegmentTranslation[];
  schemaVersion: number;
  stateVersion: number;
  /** Optional for snapshots written before the bookshelf was introduced. */
  library?: LibraryState;
  learners: Learner[];
  materials: Material[];
  materialRevisions: MaterialRevision[];
  segments: Segment[];
  exercises: Exercise[];
  exerciseVersions: ExerciseVersion[];
  blanks: Blank[];
  sessions: StudySession[];
  sessionDrafts: SessionDraft[];
  attempts: Attempt[];
  attemptCorrections: AttemptCorrection[];
  learningItems: LearningItem[];
  errorObservations: ErrorObservation[];
  errorAnalyses: ErrorAnalysis[];
  reviewCards: ReviewCard[];
  reviewAttempts: ReviewAttempt[];
  reviewEvents: ReviewEvent[];
  idempotencyReceipts: IdempotencyReceipt[];
}

export interface StateScope {
  aggregate: 'material' | 'revision' | 'session' | 'exerciseVersion';
  id: EntityId;
  /** Extra segment identities to validate within the same revision unit of work. */
  segmentIds?: readonly EntityId[];
}

export interface UnitOfWork {
  read(scope: StateQuery): AppState;
  /** Must commit all callback mutations atomically or discard them on throw. */
  run<T>(operation: (state: AppState) => T, scope: StateQuery): T;
  /** Project the response after source rows are saved, before the same transaction commits. */
  runProjected<Mutation, Result>(
    operation: (state: AppState) => Mutation,
    scope: StateQuery,
    project: (mutation: Mutation) => Result,
  ): Result;
}

export function createEmptyState(defaultLearner: Learner): AppState {
  return {
    schemaVersion: 1,
    stateVersion: 0,
    library: { shelves: [], entries: [], settings: {}, plans: [] },
    learners: [defaultLearner],
    materials: [],
    materialRevisions: [],
    segments: [],
    exercises: [],
    exerciseVersions: [],
    blanks: [],
    sessions: [],
    sessionDrafts: [],
    attempts: [],
    attemptCorrections: [],
    learningItems: [],
    errorObservations: [],
    errorAnalyses: [],
    reviewCards: [],
    reviewAttempts: [],
    reviewEvents: [],
    idempotencyReceipts: [],
  };
}
