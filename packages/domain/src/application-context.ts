import type {
  AppState,
  Attempt,
  AttemptCorrection,
  Blank,
  Clock,
  ErrorObservation,
  Exercise,
  ExerciseVersion,
  IdGenerator,
  IdKind,
  IdempotencyReceipt,
  LearningItem,
  Material,
  MaterialRevision,
  ReviewCard,
  ReviewEvent,
  SchedulerPort,
  Segment,
  SessionDraft,
  StateQuery,
  StudySession,
  UnitOfWork,
} from '@listening/contracts';
import { type ErrorHistoryReadPort } from './dictation-submission.js';
import { DomainError, invalid, notFound } from './errors.js';
import type { LinguisticAnalyzerPort, TargetEvidenceSource } from './ports/linguistics.js';
import type { StatisticsReadPort } from './ports/statistics.js';

export interface ListeningApplicationDependencies {
  unitOfWork: UnitOfWork;
  clock: Clock;
  ids: IdGenerator;
  scheduler: SchedulerPort;
  linguistics: LinguisticAnalyzerPort;
  targetEvidenceSource?: TargetEvidenceSource;
  statisticsRead?: StatisticsReadPort;
  errorHistory?: ErrorHistoryReadPort;
  learnerId?: string;
}

/** Scoped state access and transaction invariants shared by application use cases. */
export class ApplicationContext {
  protected readonly learnerId: string;

  constructor(protected readonly deps: ListeningApplicationDependencies) {
    this.learnerId = deps.learnerId ?? 'local';
  }

  protected material(state: AppState, id: string): Material {
    const material = this.learnerMaterial(state, id);
    return material.archivedAt ? notFound('material', id) : material;
  }

  protected learnerMaterial(state: AppState, id: string): Material {
    const material = state.materials.find(
      (entry) => entry.id === id && entry.learnerId === this.learnerId,
    );
    return material ?? notFound('material', id);
  }

  protected requireAvailableExerciseMaterial(state: AppState, version: ExerciseVersion): Material {
    const revision = this.revision(state, version.materialRevisionId);
    return this.material(state, revision.materialId);
  }

  protected requireAvailableLearningItemMaterial(state: AppState, item: LearningItem): Material {
    const version = this.exerciseVersion(state, item.exerciseVersionId);
    return this.requireAvailableExerciseMaterial(state, version);
  }

  protected revision(state: AppState, id: string): MaterialRevision {
    const revision = state.materialRevisions.find((entry) => entry.id === id);
    return revision ?? notFound('material_revision', id);
  }

  protected segment(state: AppState, id: string): Segment {
    const segment = state.segments.find((entry) => entry.id === id);
    return segment ?? notFound('segment', id);
  }

  protected exercise(state: AppState, id: string): Exercise {
    const exercise = state.exercises.find(
      (entry) => entry.id === id && entry.learnerId === this.learnerId,
    );
    return exercise ?? notFound('exercise', id);
  }

  protected exerciseVersion(state: AppState, id: string): ExerciseVersion {
    const version = state.exerciseVersions.find((entry) => entry.id === id);
    return version ?? notFound('exercise_version', id);
  }

  protected blank(state: AppState, id: string): Blank {
    const blank = state.blanks.find((entry) => entry.id === id);
    return blank ?? notFound('blank', id);
  }

  protected session(state: AppState, id: string): StudySession {
    const session = state.sessions.find(
      (entry) => entry.id === id && entry.learnerId === this.learnerId,
    );
    return session ?? notFound('session', id);
  }

  protected sessionDraft(state: AppState, sessionId: string): SessionDraft {
    const draft = state.sessionDrafts.find((entry) => entry.sessionId === sessionId);
    return draft ?? notFound('session_draft', sessionId);
  }

  protected attempt(state: AppState, id: string): Attempt {
    const attempt = state.attempts.find((entry) => entry.id === id);
    return attempt ?? notFound('attempt', id);
  }

  protected correction(state: AppState, id: string): AttemptCorrection {
    const correction = state.attemptCorrections.find((entry) => entry.id === id);
    return correction ?? notFound('attempt_correction', id);
  }

  protected observation(state: AppState, id: string): ErrorObservation {
    const observation = state.errorObservations.find((entry) => entry.id === id);
    return observation ?? notFound('error_observation', id);
  }

  protected learningItem(state: AppState, id: string): LearningItem {
    const item = state.learningItems.find(
      (entry) => entry.id === id && entry.learnerId === this.learnerId,
    );
    return item ?? notFound('learning_item', id);
  }

  protected reviewCard(state: AppState, id: string): ReviewCard {
    const card = state.reviewCards.find((entry) => entry.id === id);
    return card ?? notFound('review_card', id);
  }

  protected reviewEvent(state: AppState, id: string): ReviewEvent {
    const event = state.reviewEvents.find((entry) => entry.id === id);
    return event ?? notFound('review_event', id);
  }

  protected findReceipt(
    state: AppState,
    operation: IdempotencyReceipt['operation'],
    submissionId: string,
    request: string,
  ): IdempotencyReceipt | null {
    assertSubmissionId(submissionId);
    const existing = state.idempotencyReceipts.find(
      (entry) => entry.operation === operation && entry.submissionId === submissionId,
    );
    if (!existing) return null;
    if (existing.canonicalRequest !== request) {
      throw new DomainError(
        'idempotency_conflict',
        'Submission identifier was already used with a different request body',
        { entity: operation, entityId: submissionId },
      );
    }
    return existing;
  }

  protected addReceipt(
    state: AppState,
    operation: IdempotencyReceipt['operation'],
    submissionId: string,
    canonicalRequest: string,
    resultType: IdempotencyReceipt['resultType'],
    resultId: string,
  ): void {
    state.idempotencyReceipts.push({
      id: this.id('idempotency_receipt'),
      operation,
      submissionId,
      canonicalRequest,
      resultType,
      resultId,
      createdAt: this.now(),
    });
  }

  protected requireLearner(state: AppState): void {
    if (!state.learners.some((learner) => learner.id === this.learnerId))
      notFound('learner', this.learnerId);
  }

  protected assertLearner(learnerId: string): void {
    if (learnerId !== this.learnerId) notFound('learner', learnerId);
  }

  protected id(kind: IdKind): string {
    const id = this.deps.ids.next(kind);
    if (!id) invalid('IdGenerator returned an empty id', { field: 'id' });
    return id;
  }

  protected now(): string {
    const value = this.deps.clock.now();
    if (!Number.isFinite(Date.parse(value)))
      invalid('Clock returned an invalid timestamp', { field: 'now' });
    return value;
  }

  protected write<T>(operation: (state: AppState) => T, scope: StateQuery): T {
    return this.deps.unitOfWork.run((state) => {
      const result = operation(state);
      state.stateVersion += 1;
      return result;
    }, scope);
  }

  protected read<T>(operation: (state: AppState) => T, scope: StateQuery): T {
    return operation(this.deps.unitOfWork.read(scope));
  }
}

export function assertSubmissionId(value: string): void {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 200)
    invalid('submissionId must contain 1 to 200 characters', { field: 'submissionId' });
}
