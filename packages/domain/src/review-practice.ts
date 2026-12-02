import type {
  AppState,
  Blank,
  BlankResponseState,
  DueReviewItem,
  ErrorObservation,
  GradeReviewInput,
  LearningItem,
  ReviewAttempt,
  ReviewEvent,
  SubmitReviewAnswerInput,
  SubmitReviewAnswerResult,
} from '@listening/contracts';
import { countWords } from '@listening/contracts';
import { ApplicationContext, assertSubmissionId } from './application-context.js';
import { analyzeErrorForm } from './error-analysis.js';
import { DomainError, conflict, expectVersion, invalid, notFound } from './errors.js';
import { gradeAnswer } from './grading.js';
import { practiceSegment } from './session-projection.js';
import { stableJson } from './text-normalization.js';
import { targetEvidenceRequest } from './target-evidence.js';

export class ReviewPractice extends ApplicationContext {
  submitReviewAnswer(input: SubmitReviewAnswerInput): SubmitReviewAnswerResult {
    return this.write(
      (state) => {
        const request = stableJson({
          cardId: input.cardId,
          expectedCardVersion: input.expectedCardVersion,
          answer: input.answer,
          skipped: input.skipped ?? false,
        });
        const replay = this.findReceipt(state, 'review.answer', input.submissionId, request);
        if (replay) {
          const reviewAttempt = state.reviewAttempts.find((entry) => entry.id === replay.resultId);
          if (!reviewAttempt) return notFound('review_attempt', replay.resultId);
          const observation =
            state.errorObservations.find(
              (entry) =>
                entry.reviewAttemptId === reviewAttempt.id &&
                entry.invalidatedAt === null &&
                entry.deletedAt == null,
            ) ?? null;
          return {
            reviewAttempt,
            observation,
            errorGroups: [],
            idempotentReplay: true,
          };
        }
        assertSubmissionId(input.submissionId);
        const card = this.reviewCard(state, input.cardId);
        if (card.learnerId !== this.learnerId) notFound('review_card', card.id);
        if (card.status === 'suspended' || card.status === 'archived')
          invalid('Suspended or archived review cards cannot be answered', {
            entity: 'review_card',
            entityId: card.id,
          });
        expectVersion('review_card', card.id, input.expectedCardVersion, card.version);
        if (
          state.reviewAttempts.some(
            (entry) => entry.cardId === card.id && entry.cardVersion === card.version,
          )
        ) {
          throw new DomainError(
            'already_submitted',
            'This card version already has a review answer',
            { entity: 'review_card', entityId: card.id },
          );
        }
        if ((input.skipped ?? false) && input.answer !== '')
          invalid('A skipped review cannot contain an answer', { field: 'answer' });
        const item = this.learningItem(state, card.learningItemId);
        const blank = this.blank(state, item.blankId);
        const isCorrect =
          !(input.skipped ?? false) &&
          gradeAnswer(input.answer, blank.answer, blank.acceptedAnswers).isCorrect;
        const observedAt = this.now();
        const reviewAttempt: ReviewAttempt = {
          id: this.id('review_attempt'),
          learnerId: this.learnerId,
          cardId: card.id,
          cardVersion: card.version,
          submissionId: input.submissionId,
          answer: input.answer,
          skipped: input.skipped ?? false,
          isCorrect,
          suggestedRating: isCorrect ? 'good' : 'again',
          observedAt,
        };
        state.reviewAttempts.push(reviewAttempt);
        const observation = isCorrect
          ? null
          : this.addReviewObservation(state, reviewAttempt, item, blank);
        this.addReceipt(
          state,
          'review.answer',
          input.submissionId,
          request,
          'reviewAttempt',
          reviewAttempt.id,
        );
        return {
          reviewAttempt,
          observation,
          errorGroups: [],
          idempotentReplay: false,
        };
      },
      {
        aggregate: 'reviewCard',
        id: input.cardId,
        learnerId: this.learnerId,
        receipt: { operation: 'review.answer', submissionId: input.submissionId },
        includeLearnerHistory: false,
      },
    );
  }

  gradeReview(input: GradeReviewInput): ReviewEvent {
    return this.write(
      (state) => {
        const request = stableJson({
          reviewAttemptId: input.reviewAttemptId,
          expectedCardVersion: input.expectedCardVersion,
          rating: input.rating,
        });
        const replay = this.findReceipt(state, 'review.grade', input.submissionId, request);
        if (replay) return this.reviewEvent(state, replay.resultId);
        assertSubmissionId(input.submissionId);
        const reviewAttempt = state.reviewAttempts.find(
          (entry) => entry.id === input.reviewAttemptId,
        );
        if (!reviewAttempt || reviewAttempt.learnerId !== this.learnerId)
          notFound('review_attempt', input.reviewAttemptId);
        const card = this.reviewCard(state, reviewAttempt.cardId);
        expectVersion('review_card', card.id, input.expectedCardVersion, card.version);
        if (card.status === 'suspended' || card.status === 'archived') {
          conflict('A suspended or archived review card cannot be graded', {
            entity: 'review_card',
            entityId: card.id,
          });
        }
        if (reviewAttempt.cardVersion !== card.version) {
          conflict('The review answer was created for an older card version', {
            entity: 'review_card',
            entityId: card.id,
            expectedVersion: reviewAttempt.cardVersion,
            actualVersion: card.version,
          });
        }
        if (state.reviewEvents.some((event) => event.reviewAttemptId === reviewAttempt.id)) {
          throw new DomainError(
            'already_submitted',
            'This review answer already advanced the scheduler',
            { entity: 'review_attempt', entityId: reviewAttempt.id },
          );
        }
        const reviewedAt = this.now();
        const scheduled = this.deps.scheduler.review({
          current: { status: card.status, dueAt: card.dueAt, data: card.schedulerData },
          rating: input.rating,
          reviewedAt,
        });
        const updatedCard = {
          ...card,
          status: scheduled.status,
          version: card.version + 1,
          dueAt: scheduled.dueAt,
          schedulerData: scheduled.data,
          updatedAt: reviewedAt,
        };
        const event: ReviewEvent = {
          id: this.id('review_event'),
          reviewAttemptId: reviewAttempt.id,
          cardId: card.id,
          priorCardVersion: card.version,
          rating: input.rating,
          scheduledCard: updatedCard,
          submissionId: input.submissionId,
          reviewedAt,
        };
        Object.assign(card, updatedCard);
        state.reviewEvents.push(event);
        this.addReceipt(
          state,
          'review.grade',
          input.submissionId,
          request,
          'reviewEvent',
          event.id,
        );
        return event;
      },
      {
        aggregate: 'reviewAttempt',
        id: input.reviewAttemptId,
        learnerId: this.learnerId,
        receipt: { operation: 'review.grade', submissionId: input.submissionId },
      },
    );
  }

  getDueReviews(limit = 20, cardIds?: string[]): DueReviewItem[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      invalid('Review batch size must be between 1 and 100', { field: 'limit' });
    const now = this.now();
    return this.read(
      (state) => {
        const learningItems = new Map(state.learningItems.map((item) => [item.id, item]));
        return state.reviewCards
          .filter((card) => {
            const item = learningItems.get(card.learningItemId);
            return Boolean(
              card.learnerId === this.learnerId &&
              (!cardIds || cardIds.includes(card.id)) &&
              card.archivedAt === null &&
              !['suspended', 'archived'].includes(card.status) &&
              card.dueAt <= now &&
              item &&
              item.learnerId === this.learnerId &&
              item.archivedAt === null &&
              !item.paused,
            );
          })
          .sort((left, right) => left.dueAt.localeCompare(right.dueAt))
          .slice(0, limit)
          .map((card) => {
            const item = this.learningItem(state, card.learningItemId);
            const blank = this.blank(state, item.blankId);
            const segment = this.segment(state, blank.segmentId);
            const version = this.exerciseVersion(state, blank.exerciseVersionId);
            const revision = this.revision(state, version.materialRevisionId);
            const material = this.material(state, revision.materialId);
            const dueReview: DueReviewItem = {
              card,
              learningItemId: item.id,
              favorite: item.favorite,
              materialTitle: material.title,
              segment: practiceSegment(segment, [blank]),
              targetBlank: {
                id: blank.id,
                segmentId: blank.segmentId,
                wordCount: Math.max(1, countWords(blank.answer)),
              },
            };
            const pendingReview = state.reviewAttempts.find(
              (attempt) =>
                attempt.cardId === card.id &&
                attempt.cardVersion === card.version &&
                !state.reviewEvents.some((event) => event.reviewAttemptId === attempt.id),
            );
            return pendingReview
              ? {
                  ...dueReview,
                  pendingReview: { attempt: pendingReview, expectedAnswer: blank.answer },
                }
              : dueReview;
          });
      },
      {
        aggregate: 'dueReviews',
        learnerId: this.learnerId,
        now,
        limit,
        cardIds,
      },
    );
  }

  private addReviewObservation(
    state: AppState,
    reviewAttempt: ReviewAttempt,
    item: LearningItem,
    blank: Blank,
  ): ErrorObservation {
    const version = this.exerciseVersion(state, blank.exerciseVersionId);
    const revision = this.revision(state, version.materialRevisionId);
    const segment = this.segment(state, blank.segmentId);
    const responseState: BlankResponseState = reviewAttempt.skipped
      ? 'skipped'
      : reviewAttempt.answer.trim() === ''
        ? 'empty'
        : 'answered';
    const targetEvidence =
      responseState === 'answered'
        ? this.deps.targetEvidenceSource
            ?.getMany([targetEvidenceRequest(blank, segment)])
            .get(blank.id)
        : undefined;
    const analysisResult = analyzeErrorForm(
      {
        expectedAnswer: blank.answer,
        actualAnswer: reviewAttempt.answer,
        responseState,
        blank,
        segment,
      },
      this.deps.linguistics,
      targetEvidence,
    );
    const observation: ErrorObservation = {
      id: this.id('error_observation'),
      learnerId: this.learnerId,
      learningItemId: item.id,
      source: 'review',
      attemptId: null,
      reviewAttemptId: reviewAttempt.id,
      blankId: blank.id,
      canonicalAnswer: blank.answer,
      rawAnswer: reviewAttempt.answer,
      responseState,
      context: {
        materialId: revision.materialId,
        materialRevisionId: revision.id,
        exerciseVersionId: version.id,
        segmentId: segment.id,
        segmentText: segment.text,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        ...(segment.playbackStartMs != null && segment.playbackEndMs != null
          ? { playbackStartMs: segment.playbackStartMs, playbackEndMs: segment.playbackEndMs }
          : {}),
        blankStartOffset: blank.startOffset,
        blankEndOffset: blank.endOffset,
      },
      observedAt: reviewAttempt.observedAt,
      invalidatedAt: null,
      invalidationReason: null,
      deletedAt: null,
    };
    state.errorObservations.push(observation);
    state.errorAnalyses.push({
      id: this.id('error_analysis'),
      observationId: observation.id,
      version: 1,
      supersedesAnalysisId: null,
      lexicalKey: analysisResult.lexicalKey,
      formLabels: analysisResult.formLabels,
      causeLabels: [],
      createdAt: reviewAttempt.observedAt,
    });
    return observation;
  }
}
