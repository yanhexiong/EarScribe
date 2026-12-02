import type { AutosaveRevisionResult, TranslationOrigin } from './authoring.js';
import type { EntityId } from './common.js';
import type {
  CreateExerciseInput,
  DraftExerciseResult,
  ExerciseVersion,
  UpdateExerciseInput,
} from './exercises.js';
import type {
  AttemptCorrection,
  ConfirmErrorAnalysisInput,
  CorrectAttemptInput,
  CreateLearningItemInput,
  DeleteErrorObservationInput,
  ErrorAnalysis,
  ErrorDetail,
  ErrorGroup,
  ErrorGroupQuery,
  ErrorObservation,
  ErrorQuery,
  InvalidateAttemptInput,
  LearningItem,
  SaveSessionDraftInput,
  SessionDetail,
  SessionDraft,
  SetLearningItemFavoriteInput,
  SetLearningItemPausedInput,
  StatsQuery,
  StudyStats,
  SubmitAttemptInput,
  SubmitAttemptResult,
  SubmitUnitInput,
} from './learning.js';
import type {
  AttachMaterialMediaInput,
  CreateRevisionInput,
  DeleteMaterialResult,
  Material,
  MaterialDeletionImpact,
  MaterialDetail,
  MaterialRevision,
  NewMaterialInput,
  UpdateMaterialMetadataInput,
  UpdateRevisionInput,
} from './materials.js';
import type {
  DueReviewItem,
  GradeReviewInput,
  ReviewEvent,
  SubmitReviewAnswerInput,
  SubmitReviewAnswerResult,
} from './review-state.js';
import type {
  TranslationImportCue,
  TranslationImportOverwrite,
  TranslationImportSnapshot,
  TranslationImportTaskOutput,
} from './translation-import.js';

/** Stack-neutral application surface consumed by HTTP, desktop, and test adapters. */
export interface ListeningApplicationPort {
  createMaterial(input: NewMaterialInput): MaterialDetail;
  attachMaterialMedia(materialId: EntityId, input: AttachMaterialMediaInput): Material;
  updateMaterialMetadata(materialId: EntityId, input: UpdateMaterialMetadataInput): MaterialDetail;
  createRevision(materialId: EntityId, input: CreateRevisionInput): MaterialRevision;
  updateRevision(
    revisionId: EntityId,
    expectedVersion: number,
    input: UpdateRevisionInput,
  ): MaterialRevision;
  autosaveRevision(
    revisionId: EntityId,
    expectedVersion: number,
    input: UpdateRevisionInput,
  ): AutosaveRevisionResult;
  publishRevision(revisionId: EntityId, expectedVersion: number): MaterialDetail;
  captureTranslationImportSnapshot(revisionId: EntityId): TranslationImportSnapshot;
  importRevisionTranslations(
    revisionId: EntityId,
    cues: readonly TranslationImportCue[],
    overwrite: TranslationImportOverwrite,
    origin: TranslationOrigin,
    expectedVersions?: Record<string, number | null>,
    expectedRevisionVersion?: number,
  ): TranslationImportTaskOutput;
  createExerciseDraft(input: CreateExerciseInput): DraftExerciseResult;
  updateExerciseDraft(
    exerciseVersionId: EntityId,
    expectedVersion: number,
    input: UpdateExerciseInput,
  ): DraftExerciseResult;
  forkExerciseDraft(exerciseVersionId: EntityId): DraftExerciseResult;
  publishExerciseVersion(exerciseVersionId: EntityId, expectedVersion: number): ExerciseVersion;
  discardExerciseDraft(exerciseVersionId: EntityId, expectedVersion: number): ExerciseVersion;
  getMaterialDetail(materialId: EntityId): MaterialDetail;
  previewMaterialDeletion(materialId: EntityId): MaterialDeletionImpact;
  deleteMaterial(materialId: EntityId): DeleteMaterialResult;
  startSession(exerciseVersionId: EntityId): SessionDetail;
  getSessionDetail(sessionId: EntityId): SessionDetail;
  saveSessionDraft(input: SaveSessionDraftInput): SessionDraft;
  submitAttempt(input: SubmitAttemptInput): SubmitAttemptResult;
  submitUnit(input: SubmitUnitInput): SessionDetail;
  correctAttempt(input: CorrectAttemptInput): AttemptCorrection;
  createLearningItem(input: CreateLearningItemInput): LearningItem;
  confirmErrorAnalysis(input: ConfirmErrorAnalysisInput): ErrorAnalysis;
  deleteErrorObservation(input: DeleteErrorObservationInput): ErrorObservation;
  getErrors(query: ErrorQuery): ErrorDetail[];
  getErrorGroups(query: ErrorGroupQuery): ErrorGroup[];
  setLearningItemFavorite(input: SetLearningItemFavoriteInput): LearningItem;
  setLearningItemPaused(input: SetLearningItemPausedInput): LearningItem;
  invalidateAttempt(input: InvalidateAttemptInput): ErrorObservation[];
  submitReviewAnswer(input: SubmitReviewAnswerInput): SubmitReviewAnswerResult;
  gradeReview(input: GradeReviewInput): ReviewEvent;
  getDueReviews(limit?: number, cardIds?: EntityId[]): DueReviewItem[];
  getStats(query: StatsQuery): StudyStats;
}
