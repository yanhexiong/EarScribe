import type { EntityId, IsoDateTime, JsonValue } from './common.js';
import type { ErrorGroup, ErrorObservation, PracticeBlank, PracticeSegment } from './learning.js';

export type ReviewCardStatus =
  'new' | 'learning' | 'review' | 'relearning' | 'suspended' | 'archived';

export type SchedulableReviewCardStatus = Exclude<ReviewCardStatus, 'suspended' | 'archived'>;

export type ReviewCardSuspensionReason =
  'learning_item_paused' | 'invalidated' | 'error_record_deleted';

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';

export interface ReviewCard {
  id: EntityId;
  learnerId: EntityId;
  learningItemId: EntityId;
  status: ReviewCardStatus;
  suspensionReason: ReviewCardSuspensionReason | null;
  /** The scheduled state to restore when a suspended card is resumed. */
  suspendedFromStatus: SchedulableReviewCardStatus | null;
  version: number;
  dueAt: IsoDateTime;
  schedulerData: JsonValue;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  archivedAt: IsoDateTime | null;
}

/** Immutable objective result. User rating is stored in a separate ReviewEvent. */
export interface ReviewAttempt {
  id: EntityId;
  learnerId: EntityId;
  cardId: EntityId;
  cardVersion: number;
  submissionId: string;
  answer: string;
  skipped: boolean;
  isCorrect: boolean;
  suggestedRating: ReviewRating;
  observedAt: IsoDateTime;
}

export interface ReviewEvent {
  id: EntityId;
  reviewAttemptId: EntityId;
  cardId: EntityId;
  priorCardVersion: number;
  rating: ReviewRating;
  scheduledCard: ReviewCard;
  submissionId: string;
  reviewedAt: IsoDateTime;
}

export interface DueReviewItem {
  materialId?: EntityId;
  cues?: import('./review.js').ReviewCue[];
  card: ReviewCard;
  learningItemId: EntityId;
  favorite: boolean;
  materialTitle: string;
  segment: PracticeSegment;
  targetBlank: PracticeBlank;
  /** Present only after this card version has an answer awaiting its rating. */
  pendingReview?: {
    attempt: ReviewAttempt;
    expectedAnswer: string;
  };
}

export interface SubmitReviewAnswerInput {
  cardId: EntityId;
  expectedCardVersion: number;
  submissionId: string;
  answer: string;
  skipped?: boolean;
}

export interface GradeReviewInput {
  reviewAttemptId: EntityId;
  expectedCardVersion: number;
  submissionId: string;
  rating: ReviewRating;
}

export interface SchedulerState {
  status: SchedulableReviewCardStatus;
  dueAt: IsoDateTime;
  data: JsonValue;
}

export interface SchedulerCreateInput {
  now: IsoDateTime;
}

export interface SchedulerReviewInput {
  current: SchedulerState;
  rating: ReviewRating;
  reviewedAt: IsoDateTime;
}

export interface SchedulerPort {
  create(input: SchedulerCreateInput): SchedulerState;
  review(input: SchedulerReviewInput): SchedulerState;
  /** Reads a serialized schedule for restoring legacy suspended cards. */
  statusFromData(data: JsonValue): SchedulableReviewCardStatus;
}

export interface SubmitReviewAnswerResult {
  reviewAttempt: ReviewAttempt;
  observation: ErrorObservation | null;
  errorGroups: ErrorGroup[];
  idempotentReplay: boolean;
}
