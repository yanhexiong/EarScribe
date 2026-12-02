import type { AnswerMap, EntityId, IsoDateTime } from './common.js';
import type { Exercise, ExerciseVersion } from './exercises.js';

export type SessionStatus = 'in_progress' | 'completed' | 'abandoned';

export interface StudySession {
  id: EntityId;
  learnerId: EntityId;
  exerciseVersionId: EntityId;
  status: SessionStatus;
  currentSegmentId: EntityId | null;
  startedAt: IsoDateTime;
  completedAt: IsoDateTime | null;
  version: number;
}

export interface SessionDraft {
  id: EntityId;
  sessionId: EntityId;
  version: number;
  answersByBlank: AnswerMap;
  skippedBlankIds?: EntityId[];
  currentSegmentId: EntityId | null;
  audioPositionMs: number;
  updatedAt: IsoDateTime;
}

export type BlankResponseState = 'answered' | 'empty' | 'skipped';

export interface BlankOutcome {
  blankId: EntityId;
  answer: string;
  state: BlankResponseState;
  expectedAnswer: string;
  isCorrect: boolean;
}

/** The first submission for a session segment is immutable. */
export interface Attempt {
  id: EntityId;
  learnerId: EntityId;
  sessionId: EntityId;
  exerciseVersionId: EntityId;
  segmentId: EntityId;
  submissionId: string;
  answersByBlank: AnswerMap;
  skippedBlankIds: EntityId[];
  outcomes: BlankOutcome[];
  submittedBlankCount: number;
  correctBlankCount: number;
  wrongBlankCount: number;
  submittedAt: IsoDateTime;
}

/** Corrections append a new snapshot and never change the first Attempt. */
export interface AttemptCorrection {
  id: EntityId;
  attemptId: EntityId;
  submissionId: string;
  answersByBlank: AnswerMap;
  correctedAt: IsoDateTime;
}

export type ObservationSource = 'dictation' | 'review';

export interface ErrorContext {
  materialId: EntityId;
  materialRevisionId: EntityId;
  exerciseVersionId: EntityId;
  segmentId: EntityId;
  segmentText: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
  playbackStartMs?: number | null;
  playbackEndMs?: number | null;
  blankStartOffset: number;
  blankEndOffset: number;
}

/** One observation represents one wrong blank, regardless of its number of labels. */
export interface ErrorObservation {
  id: EntityId;
  learnerId: EntityId;
  learningItemId: EntityId;
  source: ObservationSource;
  attemptId: EntityId | null;
  reviewAttemptId: EntityId | null;
  blankId: EntityId;
  canonicalAnswer: string;
  rawAnswer: string;
  responseState: BlankResponseState;
  context: ErrorContext;
  observedAt: IsoDateTime;
  invalidatedAt: IsoDateTime | null;
  invalidationReason: string | null;
  /** User-hidden history entry; the original attempt and score remain immutable. */
  deletedAt?: IsoDateTime | null;
}

export type ErrorFormTag =
  | 'unanswered'
  | 'noun_plural_omission'
  | 'verb_inflection_difference'
  | 'other_inflection_difference'
  | 'spelling_difference_candidate'
  | 'wrong_word'
  | 'phrase_omission'
  | 'phrase_partial_mismatch'
  | 'undetermined';

export type LearningCauseTag =
  | 'unknown_word_or_sense'
  | 'known_but_unheard'
  | 'spelling_not_mastered'
  | 'grammar_not_noticed_or_mastered'
  | 'typing_slip'
  | 'uncertain';

export type AnalysisLabelSource = 'rule' | 'model' | 'user';

export type AnalysisLabelStatus = 'suggested' | 'confirmed' | 'rejected';

export interface AnalysisLabel<TTag extends string = string> {
  tag: TTag;
  source: AnalysisLabelSource;
  status: AnalysisLabelStatus;
  confidence: number | null;
  evidence: string[];
}

/** Analysis edits append revisions; source answers and contexts stay untouched. */
export interface ErrorAnalysis {
  id: EntityId;
  observationId: EntityId;
  version: number;
  supersedesAnalysisId: EntityId | null;
  lexicalKey: string | null;
  formLabels: AnalysisLabel<ErrorFormTag>[];
  causeLabels: AnalysisLabel<LearningCauseTag>[];
  createdAt: IsoDateTime;
}

export interface LearningItem {
  id: EntityId;
  learnerId: EntityId;
  version: number;
  contextKey: string;
  exerciseVersionId: EntityId;
  segmentId: EntityId;
  blankId: EntityId;
  targetText: string;
  lexicalKey: string;
  favorite: boolean;
  paused: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  archivedAt: IsoDateTime | null;
}

export interface SessionDetail {
  session: StudySession;
  exercise: Exercise;
  exerciseVersion: ExerciseVersion;
  /** Redacted presentation data: no answer text or character count is returned. */
  segments: PracticeSegment[];
  blanks: PracticeBlank[];
  draft: SessionDraft;
  attempts: Attempt[];
  corrections: AttemptCorrection[];
}

export interface PracticeBlank {
  id: EntityId;
  segmentId: EntityId;
  /** Number of hidden lexical words, without exposing the answer or character count. */
  wordCount: number;
}

export interface PracticeSegment {
  id: EntityId;
  ordinal: number;
  clozeText: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
  playbackStartMs?: number | null;
  playbackEndMs?: number | null;
}

export interface SaveSessionDraftInput {
  sessionId: EntityId;
  expectedVersion: number;
  answersByBlank: AnswerMap;
  /** Omitted values keep existing skips for blanks that are still unanswered and pending. */
  skippedBlankIds?: EntityId[];
  currentSegmentId: EntityId | null;
  audioPositionMs: number;
}

export interface SubmitAttemptInput {
  sessionId: EntityId;
  segmentId: EntityId;
  submissionId: string;
  answersByBlank: AnswerMap;
  skippedBlankIds?: EntityId[];
}

/** One transaction submits every remaining sentence in a learning unit. */
export interface SubmitUnitInput {
  sessionId: EntityId;
  expectedVersion: number;
  submissionId: string;
  answersByBlank: AnswerMap;
  skippedBlankIds?: EntityId[];
}

export interface SubmitAttemptResult {
  attempt: Attempt;
  outcomes: BlankOutcome[];
  observations: ErrorObservation[];
  /** Historical groups are derived at submission time and never alter the score. */
  errorGroups: ErrorGroup[];
  idempotentReplay: boolean;
}

export interface CorrectAttemptInput {
  attemptId: EntityId;
  submissionId: string;
  answersByBlank: AnswerMap;
  /** Classification edits and corrected answers commit together. */
  analysisUpdates?: ConfirmErrorAnalysisInput[];
}

export interface ConfirmErrorAnalysisInput {
  observationId: EntityId;
  expectedVersion: number;
  lexicalKey?: string | null;
  formLabels?: AnalysisLabel<ErrorFormTag>[];
  causeLabels?: AnalysisLabel<LearningCauseTag>[];
}

export interface SetLearningItemFavoriteInput {
  learningItemId: EntityId;
  favorite: boolean;
  expectedVersion: number;
}

export interface SetLearningItemPausedInput {
  learningItemId: EntityId;
  paused: boolean;
  expectedVersion: number;
}

export interface CreateLearningItemInput {
  exerciseVersionId: EntityId;
  blankId: EntityId;
  favorite?: boolean;
}

export interface InvalidateAttemptInput {
  attemptId: EntityId;
  reason: string;
}

export interface ErrorDetail {
  observation: ErrorObservation;
  analysis: ErrorAnalysis | null;
  learningItem: LearningItem;
  relatedGroups: ErrorGroup[];
}

export interface ErrorQuery {
  attemptId?: EntityId;
  learnerId: EntityId;
  lexicalKey?: string;
  formTag?: ErrorFormTag;
  causeTag?: LearningCauseTag;
  source?: ObservationSource;
  from?: IsoDateTime;
  to?: IsoDateTime;
  includeInvalidated?: boolean;
  includeDeleted?: boolean;
  limit?: number;
  cursor?: string;
}

export type ErrorGroupKind = 'lexical_item' | 'error_form' | 'learning_cause';

export interface ErrorGroup {
  id: string;
  learnerId: EntityId;
  kind: ErrorGroupKind;
  key: string;
  label: string;
  observationIds: EntityId[];
  independentSuccessAttemptIds: EntityId[];
  repeatedContextSuccessAttemptIds: EntityId[];
  correctionIds: EntityId[];
  reviewObservationIds: EntityId[];
  successfulReviewAttemptIds: EntityId[];
  occurrenceCount: number;
  independentSuccessCount: number;
  firstObservedAt: IsoDateTime | null;
  lastObservedAt: IsoDateTime | null;
  contextKeys: string[];
  /** Repeats in the same exercise segment do not count as a new context. */
  distinctContextCount: number;
  statusCoverage: 'complete' | 'partial' | 'unknown';
}

export interface ErrorGroupQuery {
  learnerId: EntityId;
  kind?: ErrorGroupKind;
  key?: string;
  includeInvalidated?: boolean;
  includeDeleted?: boolean;
}

export interface DeleteErrorObservationInput {
  observationId: EntityId;
}

export interface StatsQuery {
  learnerId: EntityId;
  from?: IsoDateTime;
  to?: IsoDateTime;
}

export interface StudyStats {
  learnerId: EntityId;
  submittedBlankCount: number;
  wrongBlankCount: number;
  correctBlankCount: number;
  unansweredBlankCount: number;
  distinctErrorObservationCount: number;
  independentSuccessCount: number;
  dueReviewCount: number;
  errorFormCounts: Partial<Record<ErrorFormTag, number>>;
  causeCounts: Partial<Record<LearningCauseTag, number>>;
  errorFormOpportunityCounts: Partial<Record<ErrorFormTag, number>>;
  from: IsoDateTime | null;
  to: IsoDateTime | null;
}

export * from './study-calendar.js';
