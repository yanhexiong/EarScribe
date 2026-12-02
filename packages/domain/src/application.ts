import type {
  AnalysisLabel,
  AppState,
  AutosaveRevisionResult,
  AttachMaterialMediaInput,
  Attempt,
  AttemptCorrection,
  Blank,
  BlankOutcome,
  ConfirmErrorAnalysisInput,
  CorrectAttemptInput,
  CreateExerciseInput,
  CreateLearningItemInput,
  CreateRevisionInput,
  DeleteErrorObservationInput,
  DeleteMaterialResult,
  DraftExerciseResult,
  DueReviewItem,
  ErrorAnalysis,
  ErrorDetail,
  ErrorFormTag,
  ErrorGroup,
  ErrorGroupQuery,
  ErrorObservation,
  ErrorQuery,
  ExerciseVersion,
  GradeReviewInput,
  InvalidateAttemptInput,
  LearningCauseTag,
  LearningItem,
  ListeningApplicationPort,
  Material,
  MaterialDeletionImpact,
  MaterialDetail,
  MaterialRevision,
  NewMaterialInput,
  ObservationSource,
  ReviewCard,
  ReviewEvent,
  SaveSessionDraftInput,
  Segment,
  SessionDetail,
  SessionDraft,
  SetLearningItemFavoriteInput,
  SetLearningItemPausedInput,
  StatsQuery,
  StudySession,
  StudyStats,
  SubmitAttemptInput,
  SubmitAttemptResult,
  SubmitReviewAnswerInput,
  SubmitReviewAnswerResult,
  SubmitUnitInput,
  UpdateExerciseInput,
  UpdateMaterialMetadataInput,
  UpdateRevisionInput,
  TranslationImportCue,
  TranslationImportOverwrite,
  TranslationImportTaskOutput,
  TranslationOrigin,
  TranslationImportSnapshot,
} from '@listening/contracts';
import { ApplicationContext, assertSubmissionId } from './application-context.js';
import { submitDictationAttempt } from './dictation-submission.js';
import { analyzeErrorForm } from './error-analysis.js';
import { aggregateErrorHistory, contextKey, latestAnalysisByObservation } from './error-history.js';
import { DomainError, expectVersion, invalid, notFound } from './errors.js';
import { ExerciseAuthoring } from './exercise-authoring.js';
import { buildDictationOutcomes } from './dictation-outcomes.js';
import { MaterialAuthoring } from './material-authoring.js';
import { ReviewPractice } from './review-practice.js';
import { requiredText } from './revision-validation.js';
import { orderedSegments, projectSessionDetail } from './session-projection.js';
import { deriveStats } from './statistics.js';
import { errorGroupId } from './error-group-projection.js';
import { normalizeLexicalKey, stableJson } from './text-normalization.js';
import { targetEvidenceRequest } from './target-evidence.js';
import type { TargetLinguisticEvidence } from './ports/linguistics.js';
export type { ListeningApplicationDependencies } from './application-context.js';

export class ListeningApplication extends ApplicationContext implements ListeningApplicationPort {
  private readonly reviewPractice = new ReviewPractice(this.deps);

  private readonly exerciseAuthoring = new ExerciseAuthoring(this.deps);

  private readonly materialAuthoring = new MaterialAuthoring(this.deps);

  createMaterial(input: NewMaterialInput): MaterialDetail {
    return this.materialAuthoring.createMaterial(input);
  }

  createRevision(materialId: string, input: CreateRevisionInput): MaterialRevision {
    return this.materialAuthoring.createRevision(materialId, input);
  }

  captureTranslationImportSnapshot(revisionId: string): TranslationImportSnapshot {
    return this.materialAuthoring.captureTranslationImportSnapshot(revisionId);
  }

  importRevisionTranslations(
    revisionId: string,
    cues: readonly TranslationImportCue[],
    overwrite: TranslationImportOverwrite,
    origin: TranslationOrigin,
    expectedVersions?: Record<string, number | null>,
    expectedRevisionVersion?: number,
  ): TranslationImportTaskOutput {
    return this.materialAuthoring.importRevisionTranslations(
      revisionId,
      cues,
      overwrite,
      origin,
      expectedVersions,
      expectedRevisionVersion,
    );
  }

  attachMaterialMedia(materialId: string, input: AttachMaterialMediaInput): Material {
    return this.materialAuthoring.attachMaterialMedia(materialId, input);
  }

  updateMaterialMetadata(materialId: string, input: UpdateMaterialMetadataInput): MaterialDetail {
    return this.materialAuthoring.updateMaterialMetadata(materialId, input);
  }

  updateRevision(
    revisionId: string,
    expectedVersion: number,
    input: UpdateRevisionInput,
  ): MaterialRevision {
    return this.materialAuthoring.updateRevision(revisionId, expectedVersion, input);
  }

  autosaveRevision(
    revisionId: string,
    expectedVersion: number,
    input: UpdateRevisionInput,
  ): AutosaveRevisionResult {
    return this.materialAuthoring.autosaveRevision(revisionId, expectedVersion, input);
  }

  publishRevision(revisionId: string, expectedVersion: number): MaterialDetail {
    return this.materialAuthoring.publishRevision(revisionId, expectedVersion);
  }

  createExerciseDraft(input: CreateExerciseInput): DraftExerciseResult {
    return this.exerciseAuthoring.createExerciseDraft(input);
  }

  updateExerciseDraft(
    exerciseVersionId: string,
    expectedVersion: number,
    input: UpdateExerciseInput,
  ): DraftExerciseResult {
    return this.exerciseAuthoring.updateExerciseDraft(exerciseVersionId, expectedVersion, input);
  }

  forkExerciseDraft(exerciseVersionId: string): DraftExerciseResult {
    return this.exerciseAuthoring.forkExerciseDraft(exerciseVersionId);
  }

  publishExerciseVersion(exerciseVersionId: string, expectedVersion: number): ExerciseVersion {
    return this.exerciseAuthoring.publishExerciseVersion(exerciseVersionId, expectedVersion);
  }

  discardExerciseDraft(exerciseVersionId: string, expectedVersion: number): ExerciseVersion {
    return this.exerciseAuthoring.discardExerciseDraft(exerciseVersionId, expectedVersion);
  }

  getMaterialDetail(materialId: string): MaterialDetail {
    return this.materialAuthoring.getMaterialDetail(materialId);
  }

  previewMaterialDeletion(materialId: string): MaterialDeletionImpact {
    return this.materialAuthoring.previewMaterialDeletion(materialId);
  }

  deleteMaterial(materialId: string): DeleteMaterialResult {
    return this.materialAuthoring.deleteMaterial(materialId);
  }

  startSession(exerciseVersionId: string): SessionDetail {
    return this.write(
      (state) => {
        const exerciseVersion = this.exerciseVersion(state, exerciseVersionId);
        if (exerciseVersion.status !== 'ready')
          invalid('Only a published exercise can be practiced', {
            entity: 'exercise_version',
            entityId: exerciseVersion.id,
          });
        const exercise = this.exercise(state, exerciseVersion.exerciseId);
        if (exercise.learnerId !== this.learnerId) notFound('exercise', exercise.id);
        this.material(state, exercise.materialId);
        const segments = orderedSegments(state, exerciseVersion.segmentIds);
        const session: StudySession = {
          id: this.id('session'),
          learnerId: this.learnerId,
          exerciseVersionId: exerciseVersion.id,
          status: 'in_progress',
          currentSegmentId: segments[0]?.id ?? null,
          startedAt: this.now(),
          completedAt: null,
          version: 1,
        };
        const draft: SessionDraft = {
          id: session.id,
          sessionId: session.id,
          version: 1,
          answersByBlank: {},
          currentSegmentId: session.currentSegmentId,
          audioPositionMs: segments[0]?.timeStartMs ?? 0,
          updatedAt: session.startedAt,
        };
        state.sessions.push(session);
        state.sessionDrafts.push(draft);
        return projectSessionDetail(state, session.id);
      },
      { aggregate: 'exerciseVersion', id: exerciseVersionId },
    );
  }

  getSessionDetail(sessionId: string): SessionDetail {
    return this.read((state) => projectSessionDetail(state, sessionId, this.learnerId), {
      aggregate: 'session',
      id: sessionId,
    });
  }

  saveSessionDraft(input: SaveSessionDraftInput): SessionDraft {
    return this.write(
      (state) => {
        const session = this.session(state, input.sessionId);
        if (session.learnerId !== this.learnerId) notFound('session', session.id);
        if (session.status !== 'in_progress')
          throw new DomainError('invalid_transition', 'Completed sessions cannot be edited');
        const draft = this.sessionDraft(state, session.id);
        expectVersion('session_draft', draft.id, input.expectedVersion, draft.version);
        const version = this.exerciseVersion(state, session.exerciseVersionId);
        const allBlankIds = new Set(version.blankIds);
        const submittedBlankIds = new Set(
          state.attempts
            .filter((attempt) => attempt.sessionId === session.id)
            .flatMap((attempt) => attempt.outcomes.map((outcome) => outcome.blankId)),
        );
        for (const blankId of Object.keys(input.answersByBlank)) {
          if (!allBlankIds.has(blankId))
            invalid('Draft contains a blank outside this exercise version', {
              entity: 'blank',
              entityId: blankId,
            });
          if (submittedBlankIds.has(blankId)) {
            throw new DomainError(
              'already_submitted',
              'A submitted blank cannot be changed in the draft',
              { entity: 'blank', entityId: blankId },
            );
          }
        }
        if (
          input.currentSegmentId !== null &&
          !version.segmentIds.includes(input.currentSegmentId)
        ) {
          invalid('Current segment is outside this exercise version', {
            entity: 'segment',
            entityId: input.currentSegmentId,
          });
        }
        if (!Number.isInteger(input.audioPositionMs) || input.audioPositionMs < 0)
          invalid('Audio position must be a non-negative integer', { field: 'audioPositionMs' });
        draft.version += 1;
        draft.answersByBlank = clone(input.answersByBlank);
        const skippedBlankIds = input.skippedBlankIds ?? draft.skippedBlankIds;
        if (skippedBlankIds)
          draft.skippedBlankIds = [...new Set(skippedBlankIds)].filter(
            (blankId) =>
              allBlankIds.has(blankId) &&
              !submittedBlankIds.has(blankId) &&
              (input.answersByBlank[blankId] ?? '') === '',
          );
        draft.currentSegmentId = input.currentSegmentId;
        draft.audioPositionMs = input.audioPositionMs;
        draft.updatedAt = this.now();
        session.currentSegmentId = input.currentSegmentId;
        session.version += 1;
        return draft;
      },
      { aggregate: 'session', id: input.sessionId },
    );
  }

  submitAttempt(input: SubmitAttemptInput): SubmitAttemptResult {
    return submitDictationAttempt({
      unitOfWork: this.deps.unitOfWork,
      learnerId: this.learnerId,
      input,
      mutate: (state) => this.submitAttemptInState(state, input),
    });
  }

  submitUnit(input: SubmitUnitInput): SessionDetail {
    return this.write(
      (state) => {
        const session = this.session(state, input.sessionId);
        if (session.learnerId !== this.learnerId) notFound('session', session.id);
        const payload = stableJson({
          ...input,
          skippedBlankIds: [...(input.skippedBlankIds ?? [])].sort(),
        });
        const receipt = this.findReceipt(
          state,
          'dictation.submit_unit',
          input.submissionId,
          payload,
        );
        if (receipt) return projectSessionDetail(state, session.id, this.learnerId);
        expectVersion('session', session.id, input.expectedVersion, session.version);
        if (session.status !== 'in_progress') invalid('本学习单元已经提交');
        const version = this.exerciseVersion(state, session.exerciseVersionId);
        const completed = new Set(
          state.attempts.filter((a) => a.sessionId === session.id).map((a) => a.segmentId),
        );
        const pending = orderedSegments(state, version.segmentIds).filter(
          (s) => !completed.has(s.id),
        );
        const blanks = state.blanks.filter(
          (b) => b.exerciseVersionId === version.id && !completed.has(b.segmentId),
        );
        const ids = new Set(blanks.map((b) => b.id));
        for (const id of [...Object.keys(input.answersByBlank), ...(input.skippedBlankIds ?? [])]) {
          if (!ids.has(id)) invalid('答案不属于本单元尚未提交的空', { entityId: id });
        }
        const skipped = new Set(input.skippedBlankIds ?? []);
        for (const segment of pending) {
          const segmentBlanks = blanks.filter((b) => b.segmentId === segment.id);
          this.submitAttemptInState(state, {
            sessionId: session.id,
            segmentId: segment.id,
            submissionId: this.id('attempt'),
            answersByBlank: Object.fromEntries(
              segmentBlanks.map((b) => [b.id, input.answersByBlank[b.id] ?? '']),
            ),
            skippedBlankIds: segmentBlanks.filter((b) => skipped.has(b.id)).map((b) => b.id),
          });
        }
        this.addReceipt(
          state,
          'dictation.submit_unit',
          input.submissionId,
          payload,
          'session',
          session.id,
        );
        return projectSessionDetail(state, session.id, this.learnerId);
      },
      {
        aggregate: 'sessionSubmission',
        id: input.sessionId,
        learnerId: this.learnerId,
        receipt: { operation: 'dictation.submit_unit', submissionId: input.submissionId },
        includeHistory: false,
      },
    );
  }

  private submitAttemptInState(
    state: AppState,
    input: SubmitAttemptInput,
  ): Omit<SubmitAttemptResult, 'errorGroups'> {
    const requestPayload = stableJson({
      sessionId: input.sessionId,
      segmentId: input.segmentId,
      answersByBlank: input.answersByBlank,
      skippedBlankIds: [...(input.skippedBlankIds ?? [])].sort(),
    });
    const replay = this.findReceipt(state, 'dictation.submit', input.submissionId, requestPayload);
    if (replay) {
      const attempt = this.attempt(state, replay.resultId);
      const observations = state.errorObservations.filter(
        (entry) =>
          entry.attemptId === attempt.id && entry.invalidatedAt === null && entry.deletedAt == null,
      );
      return {
        attempt,
        outcomes: attempt.outcomes,
        observations,
        idempotentReplay: true,
      };
    }

    const session = this.session(state, input.sessionId);
    if (session.learnerId !== this.learnerId) notFound('session', session.id);
    if (session.status !== 'in_progress')
      throw new DomainError('invalid_transition', 'Only an active session accepts an attempt');
    const exerciseVersion = this.exerciseVersion(state, session.exerciseVersionId);
    if (!exerciseVersion.segmentIds.includes(input.segmentId))
      invalid('Segment is outside this exercise version', {
        entity: 'segment',
        entityId: input.segmentId,
      });
    if (
      state.attempts.some(
        (attempt) => attempt.sessionId === session.id && attempt.segmentId === input.segmentId,
      )
    ) {
      throw new DomainError(
        'already_submitted',
        'This segment already has an immutable first submission',
        { entity: 'segment', entityId: input.segmentId },
      );
    }
    assertSubmissionId(input.submissionId);
    const segment = this.segment(state, input.segmentId);
    const blanks = exerciseVersion.blankIds
      .map((id) => this.blank(state, id))
      .filter((blank) => blank.segmentId === segment.id);
    const blanksById = new Map(blanks.map((blank) => [blank.id, blank]));
    if (blanks.length === 0)
      invalid('Segment has no blanks to submit', { entity: 'segment', entityId: segment.id });
    const blankIds = new Set(blanks.map((blank) => blank.id));
    for (const blankId of Object.keys(input.answersByBlank)) {
      if (!blankIds.has(blankId))
        invalid('Attempt contains an answer outside this segment', {
          entity: 'blank',
          entityId: blankId,
        });
    }
    const skipped = new Set(input.skippedBlankIds ?? []);
    for (const blankId of skipped) {
      if (!blankIds.has(blankId))
        invalid('Skipped blank is outside this segment', { entity: 'blank', entityId: blankId });
      if ((input.answersByBlank[blankId] ?? '') !== '')
        invalid('A skipped blank cannot also contain an answer', {
          entity: 'blank',
          entityId: blankId,
        });
    }

    const outcomes = buildDictationOutcomes(blanks, input.answersByBlank, skipped);
    const targetEvidenceByBlank = this.deps.targetEvidenceSource?.getMany(
      outcomes
        .filter((outcome) => !outcome.isCorrect)
        .flatMap((outcome) => {
          const blank = blanksById.get(outcome.blankId);
          return blank ? [targetEvidenceRequest(blank, segment)] : [];
        }),
    );
    const now = this.now();
    const attempt: Attempt = {
      id: this.id('attempt'),
      learnerId: this.learnerId,
      sessionId: session.id,
      exerciseVersionId: exerciseVersion.id,
      segmentId: segment.id,
      submissionId: input.submissionId,
      answersByBlank: Object.fromEntries(
        blanks.map((blank) => [blank.id, input.answersByBlank[blank.id] ?? '']),
      ),
      skippedBlankIds: [...skipped],
      outcomes,
      submittedBlankCount: outcomes.length,
      correctBlankCount: outcomes.filter((outcome) => outcome.isCorrect).length,
      wrongBlankCount: outcomes.filter((outcome) => !outcome.isCorrect).length,
      submittedAt: now,
    };
    state.attempts.push(attempt);
    const observations = outcomes
      .filter((outcome) => !outcome.isCorrect)
      .map((outcome) =>
        this.addErrorObservation(
          state,
          attempt,
          outcome,
          this.blank(state, outcome.blankId),
          segment,
          'dictation',
          targetEvidenceByBlank?.get(outcome.blankId),
        ),
      );
    const draft = this.sessionDraft(state, session.id);
    draft.version += 1;
    draft.answersByBlank = Object.fromEntries(
      Object.entries(draft.answersByBlank).filter(([blankId]) => !blankIds.has(blankId)),
    );
    if (draft.skippedBlankIds)
      draft.skippedBlankIds = draft.skippedBlankIds.filter((blankId) => !blankIds.has(blankId));
    const ordered = orderedSegments(state, exerciseVersion.segmentIds);
    const completedIds = new Set(
      state.attempts
        .filter((entry) => entry.sessionId === session.id)
        .map((entry) => entry.segmentId),
    );
    const nextSegment = ordered.find((entry) => !completedIds.has(entry.id));
    draft.currentSegmentId = nextSegment?.id ?? null;
    draft.audioPositionMs = nextSegment?.timeStartMs ?? 0;
    draft.updatedAt = now;
    session.currentSegmentId = nextSegment?.id ?? null;
    session.status = nextSegment ? 'in_progress' : 'completed';
    session.completedAt = nextSegment ? null : now;
    session.version += 1;
    this.addReceipt(
      state,
      'dictation.submit',
      input.submissionId,
      requestPayload,
      'attempt',
      attempt.id,
    );
    return {
      attempt,
      outcomes,
      observations,
      idempotentReplay: false,
    };
  }

  correctAttempt(input: CorrectAttemptInput): AttemptCorrection {
    return this.write(
      (state) => {
        const payload = stableJson({
          attemptId: input.attemptId,
          answersByBlank: input.answersByBlank,
          ...(input.analysisUpdates?.length ? { analysisUpdates: input.analysisUpdates } : {}),
        });
        const replay = this.findReceipt(state, 'dictation.correct', input.submissionId, payload);
        if (replay) return this.correction(state, replay.resultId);
        assertSubmissionId(input.submissionId);
        const attempt = this.attempt(state, input.attemptId);
        if (attempt.learnerId !== this.learnerId) notFound('attempt', attempt.id);
        const validBlankIds = new Set(attempt.outcomes.map((outcome) => outcome.blankId));
        for (const blankId of Object.keys(input.answersByBlank)) {
          if (!validBlankIds.has(blankId))
            invalid('Correction contains a blank outside the original attempt', {
              entity: 'blank',
              entityId: blankId,
            });
        }
        const updatedObservations = new Set<string>();
        for (const update of input.analysisUpdates ?? []) {
          const observation = this.observation(state, update.observationId);
          if (observation.attemptId !== attempt.id || updatedObservations.has(observation.id))
            invalid('错误分类必须属于本次订正，且不能重复');
          updatedObservations.add(observation.id);
          this.confirmErrorAnalysisInState(state, update);
        }
        const correction: AttemptCorrection = {
          id: this.id('attempt_correction'),
          attemptId: attempt.id,
          submissionId: input.submissionId,
          answersByBlank: clone(input.answersByBlank),
          correctedAt: this.now(),
        };
        state.attemptCorrections.push(correction);
        this.addReceipt(
          state,
          'dictation.correct',
          input.submissionId,
          payload,
          'correction',
          correction.id,
        );
        return correction;
      },
      {
        aggregate: 'attempt',
        id: input.attemptId,
        learnerId: this.learnerId,
        receipt: { operation: 'dictation.correct', submissionId: input.submissionId },
      },
    );
  }

  createLearningItem(input: CreateLearningItemInput): LearningItem {
    return this.write(
      (state) => {
        const version = this.exerciseVersion(state, input.exerciseVersionId);
        this.requireAvailableExerciseMaterial(state, version);
        if (version.status !== 'ready')
          invalid('Only a published exercise can create a learning item');
        const blank = this.blank(state, input.blankId);
        if (!version.blankIds.includes(blank.id))
          invalid('Blank is outside the selected exercise version', {
            entity: 'blank',
            entityId: blank.id,
          });
        const item = this.ensureLearningItem(state, version, blank, null, input.favorite ?? true);
        if (item.favorite) this.ensureReviewCard(state, item);
        return item;
      },
      {
        aggregate: 'learningItemByTarget',
        learnerId: this.learnerId,
        exerciseVersionId: input.exerciseVersionId,
        blankId: input.blankId,
      },
    );
  }

  confirmErrorAnalysis(input: ConfirmErrorAnalysisInput): ErrorAnalysis {
    return this.write((state) => this.confirmErrorAnalysisInState(state, input), {
      aggregate: 'observation',
      id: input.observationId,
      learnerId: this.learnerId,
    });
  }

  deleteErrorObservation(input: DeleteErrorObservationInput): ErrorObservation {
    return this.write(
      (state) => {
        const observation = this.observation(state, input.observationId);
        if (observation.learnerId !== this.learnerId) notFound('error_observation', observation.id);
        if (observation.deletedAt != null) return observation;

        observation.deletedAt = this.now();
        const hasActiveObservation = state.errorObservations.some(
          (entry) =>
            entry.learningItemId === observation.learningItemId &&
            entry.invalidatedAt === null &&
            entry.deletedAt == null,
        );
        if (!hasActiveObservation) {
          const item = this.learningItem(state, observation.learningItemId);
          for (const card of state.reviewCards.filter(
            (entry) => entry.learnerId === this.learnerId && entry.learningItemId === item.id,
          )) {
            if (card.archivedAt !== null || card.status === 'archived') continue;
            if (card.status === 'suspended' && card.suspensionReason === 'invalidated') continue;
            if (card.status !== 'suspended') card.suspendedFromStatus = card.status;
            card.status = 'suspended';
            card.suspensionReason = 'error_record_deleted';
            card.version += 1;
            card.updatedAt = observation.deletedAt;
          }
        }
        return observation;
      },
      {
        aggregate: 'observation',
        id: input.observationId,
        learnerId: this.learnerId,
      },
    );
  }

  private confirmErrorAnalysisInState(
    state: AppState,
    input: ConfirmErrorAnalysisInput,
  ): ErrorAnalysis {
    const observation = this.observation(state, input.observationId);
    if (observation.learnerId !== this.learnerId) notFound('error_observation', observation.id);
    if (observation.deletedAt != null) invalid('已删除的错词记录不能再修改归纳');
    const latest = latestAnalysisByObservation(state).get(observation.id) ?? null;
    expectVersion('error_analysis', observation.id, input.expectedVersion, latest?.version ?? 0);
    const formLabels =
      input.formLabels === undefined
        ? (latest?.formLabels ?? [])
        : sanitizeUserLabels(input.formLabels);
    const causeLabels =
      input.causeLabels === undefined
        ? (latest?.causeLabels ?? [])
        : sanitizeUserLabels(input.causeLabels);
    const lexicalKey =
      input.lexicalKey === undefined
        ? (latest?.lexicalKey ?? normalizeLexicalKey(observation.canonicalAnswer))
        : input.lexicalKey === null
          ? null
          : normalizeLexicalKey(input.lexicalKey);
    const analysis: ErrorAnalysis = {
      id: this.id('error_analysis'),
      observationId: observation.id,
      version: (latest?.version ?? 0) + 1,
      supersedesAnalysisId: latest?.id ?? null,
      lexicalKey,
      formLabels,
      causeLabels,
      createdAt: this.now(),
    };
    state.errorAnalyses.push(analysis);
    const item = state.learningItems.find((entry) => entry.id === observation.learningItemId);
    if (item && lexicalKey && item.lexicalKey !== lexicalKey) {
      item.lexicalKey = lexicalKey;
      item.version += 1;
      item.updatedAt = this.now();
    }
    return analysis;
  }

  getErrors(query: ErrorQuery, options: { includeRelatedGroups?: boolean } = {}): ErrorDetail[] {
    this.assertLearner(query.learnerId);
    return this.read(
      (state) => {
        const latest = latestAnalysisByObservation(state);
        const itemsById = new Map(state.learningItems.map((item) => [item.id, item]));
        const rows = state.errorObservations
          .filter((observation) => observation.learnerId === this.learnerId)
          .filter((observation) => !query.attemptId || observation.attemptId === query.attemptId)
          .filter((observation) => query.includeInvalidated || observation.invalidatedAt === null)
          .filter((observation) => query.includeDeleted || observation.deletedAt == null)
          .filter((observation) => !query.source || observation.source === query.source)
          .filter((observation) => !query.from || observation.observedAt >= query.from)
          .filter((observation) => !query.to || observation.observedAt <= query.to)
          .filter((observation) => {
            const analysis = latest.get(observation.id);
            if (
              query.lexicalKey &&
              normalizeLexicalKey(analysis?.lexicalKey ?? observation.canonicalAnswer) !==
                normalizeLexicalKey(query.lexicalKey)
            )
              return false;
            if (
              query.formTag &&
              !analysis?.formLabels.some(
                (entry) => entry.tag === query.formTag && entry.status !== 'rejected',
              )
            )
              return false;
            if (
              query.causeTag &&
              !analysis?.causeLabels.some(
                (entry) => entry.tag === query.causeTag && entry.status === 'confirmed',
              )
            )
              return false;
            return true;
          })
          .sort((left, right) => right.observedAt.localeCompare(left.observedAt));
        const cursorIndex = query.cursor
          ? rows.findIndex((entry) => entry.id === query.cursor)
          : -1;
        const page = cursorIndex >= 0 ? rows.slice(cursorIndex + 1) : rows;
        const limit =
          query.limit === undefined ? 100 : Math.max(1, Math.min(500, Math.floor(query.limit)));
        const selected = page.slice(0, limit);
        if (selected.length === 0) return [];
        const relatedGroupsById = new Map<string, ErrorGroup>();
        const lexicalKeys = [
          ...new Set(
            selected.flatMap((observation) => {
              const item = itemsById.get(observation.learningItemId);
              return item ? [normalizeLexicalKey(item.lexicalKey)] : [];
            }),
          ),
        ];
        if (options.includeRelatedGroups !== false) {
          const relatedGroups = this.deps.errorHistory?.getGroupsForKeys
            ? this.deps.errorHistory.getGroupsForKeys(this.learnerId, lexicalKeys)
            : aggregateErrorHistory(
                state,
                { learnerId: this.learnerId, kind: 'lexical_item', keys: lexicalKeys },
                this.deps.linguistics,
                this.deps.targetEvidenceSource,
              );
          for (const group of relatedGroups) {
            if (group.kind === 'lexical_item')
              relatedGroupsById.set(errorGroupId(group.kind, group.key), group);
          }
        }
        return selected.map((observation) => {
          const learningItem = itemsById.get(observation.learningItemId);
          if (!learningItem) return notFound('learning_item', observation.learningItemId);
          return {
            observation,
            analysis: latest.get(observation.id) ?? null,
            learningItem,
            relatedGroups: [
              relatedGroupsById.get(
                errorGroupId('lexical_item', normalizeLexicalKey(learningItem.lexicalKey)),
              ),
            ].filter((group): group is ErrorGroup => group !== undefined),
          };
        });
      },
      {
        aggregate: 'history',
        learnerId: this.learnerId,
        view: 'errors',
        attemptId: query.attemptId,
        lexicalKey: query.lexicalKey ? normalizeLexicalKey(query.lexicalKey) : undefined,
        formTag: query.formTag,
        causeTag: query.causeTag,
        source: query.source,
        from: query.from,
        to: query.to,
        includeInvalidated: query.includeInvalidated,
        includeDeleted: query.includeDeleted,
        cursor: query.cursor,
        limit: query.limit,
        includeHistory:
          options.includeRelatedGroups !== false &&
          this.deps.errorHistory?.getGroupsForKeys === undefined,
      },
    );
  }

  getErrorGroups(query: ErrorGroupQuery): ErrorGroup[] {
    this.assertLearner(query.learnerId);
    if (this.deps.errorHistory) return this.deps.errorHistory.getGroups(query);
    return this.read(
      (state) =>
        aggregateErrorHistory(state, query, this.deps.linguistics, this.deps.targetEvidenceSource),
      {
        aggregate: 'history',
        learnerId: this.learnerId,
        view: 'groups',
        kind: query.kind,
        key: query.key,
        lexicalKey: query.key ? normalizeLexicalKey(query.key) : undefined,
        includeInvalidated: query.includeInvalidated,
        includeDeleted: query.includeDeleted,
      },
    );
  }

  setLearningItemFavorite(input: SetLearningItemFavoriteInput): LearningItem {
    return this.write(
      (state) => {
        const item = state.learningItems.find((entry) => entry.id === input.learningItemId);
        if (!item || item.learnerId !== this.learnerId)
          notFound('learning_item', input.learningItemId);
        this.requireAvailableLearningItemMaterial(state, item);
        expectVersion('learning_item', item.id, input.expectedVersion, item.version);
        item.favorite = input.favorite;
        item.version += 1;
        item.updatedAt = this.now();
        if (input.favorite) this.ensureReviewCard(state, item);
        return item;
      },
      {
        aggregate: 'learningItem',
        id: input.learningItemId,
        learnerId: this.learnerId,
      },
    );
  }

  setLearningItemPaused(input: SetLearningItemPausedInput): LearningItem {
    return this.write(
      (state) => {
        const item = state.learningItems.find((entry) => entry.id === input.learningItemId);
        if (!item || item.learnerId !== this.learnerId)
          notFound('learning_item', input.learningItemId);
        this.requireAvailableLearningItemMaterial(state, item);
        expectVersion('learning_item', item.id, input.expectedVersion, item.version);

        const wasPaused = item.paused ?? false;
        const observations = state.errorObservations.filter(
          (entry) => entry.learningItemId === item.id,
        );
        const invalidatedOnly =
          observations.length > 0 && observations.every((entry) => entry.invalidatedAt !== null);
        const now = this.now();
        for (const card of state.reviewCards.filter(
          (entry) =>
            entry.learnerId === this.learnerId &&
            entry.learningItemId === item.id &&
            entry.archivedAt === null &&
            entry.status !== 'archived',
        )) {
          if (card.status === 'archived') continue;
          if (input.paused) {
            if (card.status === 'suspended') {
              if (
                card.suspensionReason === 'invalidated' ||
                card.suspensionReason === 'error_record_deleted'
              )
                continue;
              if (card.suspensionReason == null && invalidatedOnly) {
                card.suspensionReason = 'invalidated';
                card.version += 1;
                card.updatedAt = now;
                continue;
              }
              const needsMigration =
                card.suspensionReason !== 'learning_item_paused' ||
                card.suspendedFromStatus == null;
              if (needsMigration) {
                card.suspendedFromStatus =
                  card.suspendedFromStatus ??
                  this.deps.scheduler.statusFromData(card.schedulerData);
                card.suspensionReason = 'learning_item_paused';
                card.version += 1;
                card.updatedAt = now;
              }
              continue;
            }
            card.suspendedFromStatus = card.status;
            card.status = 'suspended';
            card.suspensionReason = 'learning_item_paused';
          } else {
            if (card.status !== 'suspended') continue;
            if (
              card.suspensionReason === 'invalidated' ||
              card.suspensionReason === 'error_record_deleted'
            )
              continue;
            if (card.suspensionReason == null && invalidatedOnly) {
              card.suspensionReason = 'invalidated';
              card.version += 1;
              card.updatedAt = now;
              continue;
            }
            card.status =
              card.suspendedFromStatus ?? this.deps.scheduler.statusFromData(card.schedulerData);
            card.suspendedFromStatus = null;
            card.suspensionReason = null;
          }
          card.version += 1;
          card.updatedAt = now;
        }

        item.paused = input.paused;
        if (wasPaused !== input.paused) {
          item.version += 1;
          item.updatedAt = now;
        }
        return item;
      },
      {
        aggregate: 'learningItem',
        id: input.learningItemId,
        learnerId: this.learnerId,
      },
    );
  }

  invalidateAttempt(input: InvalidateAttemptInput): ErrorObservation[] {
    return this.write(
      (state) => {
        const attempt = this.attempt(state, input.attemptId);
        if (attempt.learnerId !== this.learnerId) notFound('attempt', attempt.id);
        const reason = requiredText(input.reason, 'reason');
        const now = this.now();
        const affected = state.errorObservations.filter((entry) => entry.attemptId === attempt.id);
        for (const observation of affected) {
          if (observation.invalidatedAt === null) {
            observation.invalidatedAt = now;
            observation.invalidationReason = reason;
          }
        }
        const itemIds = new Set(affected.map((observation) => observation.learningItemId));
        for (const card of state.reviewCards.filter((entry) => itemIds.has(entry.learningItemId))) {
          const hasValidObservation = state.errorObservations.some(
            (entry) =>
              entry.learningItemId === card.learningItemId &&
              entry.invalidatedAt === null &&
              entry.deletedAt == null,
          );
          if (!hasValidObservation && card.status !== 'archived') {
            if (card.status === 'suspended' && card.suspensionReason === 'invalidated') continue;
            if (card.status !== 'suspended') {
              card.suspendedFromStatus = card.status;
              card.status = 'suspended';
            }
            card.suspensionReason = 'invalidated';
            card.version += 1;
            card.updatedAt = now;
          }
        }
        return affected;
      },
      { aggregate: 'attempt', id: input.attemptId, learnerId: this.learnerId },
    );
  }

  submitReviewAnswer(input: SubmitReviewAnswerInput): SubmitReviewAnswerResult {
    return this.reviewPractice.submitReviewAnswer(input);
  }

  gradeReview(input: GradeReviewInput): ReviewEvent {
    return this.reviewPractice.gradeReview(input);
  }

  getDueReviews(limit = 20, cardIds?: string[]): DueReviewItem[] {
    return this.reviewPractice.getDueReviews(limit, cardIds);
  }

  getStats(query: StatsQuery): StudyStats {
    this.assertLearner(query.learnerId);
    const now = this.now();
    if (this.deps.statisticsRead) return this.deps.statisticsRead.getStats(query, now);
    return this.read(
      (state) =>
        deriveStats(state, query, now, this.deps.linguistics, this.deps.targetEvidenceSource),
      {
        aggregate: 'statistics',
        learnerId: this.learnerId,
        from: query.from,
        to: query.to,
        now,
      },
    );
  }

  private addErrorObservation(
    state: AppState,
    attempt: Attempt,
    outcome: BlankOutcome,
    blank: Blank,
    segment: Segment,
    source: ObservationSource,
    targetEvidence?: TargetLinguisticEvidence,
  ): ErrorObservation {
    const version = this.exerciseVersion(state, attempt.exerciseVersionId);
    const revision = this.revision(state, version.materialRevisionId);
    const analysisResult = analyzeErrorForm(
      {
        expectedAnswer: blank.answer,
        actualAnswer: outcome.answer,
        responseState: outcome.state,
        blank,
        segment,
      },
      this.deps.linguistics,
      targetEvidence,
    );
    const learningItem = this.ensureLearningItem(
      state,
      version,
      blank,
      analysisResult.lexicalKey,
      false,
      targetEvidence,
    );
    this.ensureReviewCard(state, learningItem);
    const observation: ErrorObservation = {
      id: this.id('error_observation'),
      learnerId: this.learnerId,
      learningItemId: learningItem.id,
      source,
      attemptId: source === 'dictation' ? attempt.id : null,
      reviewAttemptId: null,
      blankId: blank.id,
      canonicalAnswer: blank.answer,
      rawAnswer: outcome.answer,
      responseState: outcome.state,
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
      observedAt: this.now(),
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
      createdAt: observation.observedAt,
    });
    return observation;
  }

  private ensureLearningItem(
    state: AppState,
    exerciseVersion: ExerciseVersion,
    blank: Blank,
    lexicalKeyOverride: string | null,
    favorite: boolean,
    targetEvidence?: TargetLinguisticEvidence,
  ): LearningItem {
    const revision = this.revision(state, exerciseVersion.materialRevisionId);
    const segment = this.segment(state, blank.segmentId);
    const itemContext = contextKey({
      materialId: revision.materialId,
      segmentId: segment.id,
      blankStartOffset: blank.startOffset,
      blankEndOffset: blank.endOffset,
    });
    const existing = state.learningItems.find(
      (item) => item.learnerId === this.learnerId && item.contextKey === itemContext,
    );
    if (existing) {
      if (favorite && !existing.favorite) {
        existing.favorite = true;
        existing.version += 1;
        existing.updatedAt = this.now();
      }
      if (lexicalKeyOverride && existing.lexicalKey !== lexicalKeyOverride) {
        existing.lexicalKey = lexicalKeyOverride;
        existing.version += 1;
        existing.updatedAt = this.now();
      }
      return existing;
    }
    const target =
      targetEvidence ??
      this.deps.targetEvidenceSource
        ?.getMany([targetEvidenceRequest(blank, segment)])
        .get(blank.id);
    const inferredLemma =
      target?.lemma ??
      this.deps.linguistics.inspect({
        contextText: segment.text,
        targetStartOffset: blank.startOffset,
        targetEndOffset: blank.endOffset,
        expectedAnswer: blank.answer,
        submittedAnswer: blank.answer,
        partOfSpeechHint: blank.partOfSpeechHint,
      }).lemma;
    const item: LearningItem = {
      id: this.id('learning_item'),
      learnerId: this.learnerId,
      version: 1,
      contextKey: itemContext,
      exerciseVersionId: exerciseVersion.id,
      segmentId: segment.id,
      blankId: blank.id,
      targetText: blank.answer,
      lexicalKey: normalizeLexicalKey(
        lexicalKeyOverride || blank.targetLemma || inferredLemma || blank.answer,
      ),
      favorite,
      paused: false,
      createdAt: this.now(),
      updatedAt: this.now(),
      archivedAt: null,
    };
    state.learningItems.push(item);
    if (favorite) this.ensureReviewCard(state, item);
    return item;
  }

  private ensureReviewCard(state: AppState, item: LearningItem): ReviewCard {
    const existing = state.reviewCards.find(
      (card) =>
        card.learnerId === this.learnerId &&
        card.learningItemId === item.id &&
        card.status !== 'archived',
    );
    if (existing) {
      if (existing.status === 'suspended' && existing.suspensionReason === 'error_record_deleted') {
        if (item.paused) {
          existing.suspensionReason = 'learning_item_paused';
        } else {
          existing.status =
            existing.suspendedFromStatus ??
            this.deps.scheduler.statusFromData(existing.schedulerData);
          existing.suspensionReason = null;
          existing.suspendedFromStatus = null;
        }
        existing.version += 1;
        existing.updatedAt = this.now();
      }
      return existing;
    }
    const now = this.now();
    const scheduled = this.deps.scheduler.create({ now });
    const card: ReviewCard = {
      id: this.id('review_card'),
      learnerId: this.learnerId,
      learningItemId: item.id,
      status: item.paused ? 'suspended' : scheduled.status,
      suspensionReason: item.paused ? 'learning_item_paused' : null,
      suspendedFromStatus: item.paused ? scheduled.status : null,
      version: 1,
      dueAt: scheduled.dueAt,
      schedulerData: scheduled.data,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    state.reviewCards.push(card);
    return card;
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function sanitizeUserLabels<T extends ErrorFormTag | LearningCauseTag>(
  labels: AnalysisLabel<T>[],
): AnalysisLabel<T>[] {
  return [
    ...new Map(
      labels.map((entry) => [
        entry.tag,
        {
          tag: entry.tag,
          source: 'user' as const,
          status: entry.status === 'rejected' ? ('rejected' as const) : ('confirmed' as const),
          confidence: null,
          evidence: [],
        },
      ]),
    ).values(),
  ];
}
