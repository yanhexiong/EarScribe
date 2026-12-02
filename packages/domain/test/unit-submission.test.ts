import { describe, expect, it } from 'vitest';
import { createEmptyState, type IdKind } from '@listening/contracts';
import {
  ListeningApplication,
  MemoryUnitOfWork,
  createFsrsScheduler,
  createLibraryLinguisticAnalyzer,
} from '../src/index.js';

function setup() {
  const now = '2026-09-29T00:00:00.000Z';
  const store = new MemoryUnitOfWork(
    createEmptyState({ id: 'local', timeZone: 'Asia/Shanghai', createdAt: now }),
  );
  let id = 0;
  const app = new ListeningApplication({
    unitOfWork: store,
    clock: { now: () => now },
    ids: { next: (kind: IdKind) => `${kind}_${++id}` },
    learnerId: 'local',
    scheduler: createFsrsScheduler(),
    linguistics: createLibraryLinguisticAnalyzer(),
  });
  const texts = ['We have two dogs.', 'I look forward to it.'];
  const text = texts.join('\n');
  const material = app.createMaterial({
    title: 'Two-sentence unit',
    mediaId: 'media',
    durationMs: 8000,
    initialText: text,
    initialSegments: texts.map((sentence, i) => ({
      text: sentence,
      textStartOffset: i === 0 ? 0 : texts[0].length + 1,
      textEndOffset: (i === 0 ? 0 : texts[0].length + 1) + sentence.length,
      timeStartMs: i * 4000,
      timeEndMs: (i + 1) * 4000,
      alignmentStatus: 'manual',
    })),
  });
  app.publishRevision(material.revision!.id, material.revision!.version);
  const draft = app.createExerciseDraft({
    materialId: material.material.id,
    materialRevisionId: material.revision!.id,
    segmentIds: material.segments.map((s) => s.id),
    blanks: [
      {
        segmentId: material.segments[0].id,
        startOffset: 12,
        endOffset: 16,
        partOfSpeechHint: 'noun',
        metadataSource: 'user',
      },
      { segmentId: material.segments[1].id, startOffset: 2, endOffset: 17 },
    ],
  });
  app.publishExerciseVersion(draft.exerciseVersion.id, draft.exerciseVersion.version);
  const session = app.startSession(draft.exerciseVersion.id);
  return { app, store, session, blanks: draft.blanks };
}

describe('whole learning unit submission', () => {
  it('keeps all answers private until one transaction submits every sentence, with one error per phrase', () => {
    const { app, store, session, blanks } = setup();
    const answers = { [blanks[0].id]: 'dog', [blanks[1].id]: '' };
    app.saveSessionDraft({
      sessionId: session.session.id,
      expectedVersion: session.draft.version,
      answersByBlank: answers,
      currentSegmentId: session.segments[1].id,
      audioPositionMs: 5000,
    });
    expect(store.readFullSnapshot().attempts).toHaveLength(0);
    const before = app.getSessionDetail(session.session.id);
    expect(before.attempts).toHaveLength(0);
    expect(before.segments[1].clozeText).not.toContain('look forward to');
    const input = {
      sessionId: session.session.id,
      expectedVersion: before.session.version,
      submissionId: 'unit-submit',
      answersByBlank: answers,
    };
    const result = app.submitUnit(input);
    expect(result.session.status).toBe('completed');
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts.reduce((n, a) => n + a.wrongBlankCount, 0)).toBe(2);
    expect(result.attempts[1].outcomes).toHaveLength(1);
    expect(app.submitUnit(input).attempts).toHaveLength(2);
    expect(store.readFullSnapshot().errorObservations).toHaveLength(2);
    expect(() => app.submitUnit({ ...input, answersByBlank: {} })).toThrow();
  });

  it('rolls back the whole unit when a later sentence fails validation', () => {
    const { app, store, session, blanks } = setup();
    expect(() =>
      app.submitUnit({
        sessionId: session.session.id,
        expectedVersion: session.session.version,
        submissionId: 'bad-unit',
        answersByBlank: { [blanks[0].id]: 'dog', [blanks[1].id]: 'wrong' },
        skippedBlankIds: [blanks[1].id],
      }),
    ).toThrow();
    expect(store.readFullSnapshot().attempts).toHaveLength(0);
    expect(store.readFullSnapshot().errorObservations).toHaveLength(0);
    expect(app.getSessionDetail(session.session.id).session.status).toBe('in_progress');
  });

  it('retains skips for pending sentences when one sentence is submitted on its own', () => {
    const { app, session, blanks } = setup();
    const [first, second] = blanks;
    app.saveSessionDraft({
      sessionId: session.session.id,
      expectedVersion: session.draft.version,
      answersByBlank: {},
      skippedBlankIds: [first.id, second.id],
      currentSegmentId: session.segments[0].id,
      audioPositionMs: 0,
    });
    app.submitAttempt({
      sessionId: session.session.id,
      segmentId: session.segments[0].id,
      submissionId: 'submit-first-sentence',
      answersByBlank: {},
      skippedBlankIds: [first.id],
    });
    const resumed = app.getSessionDetail(session.session.id);
    expect(resumed.draft.skippedBlankIds).toEqual([second.id]);
    const saved = app.saveSessionDraft({
      sessionId: session.session.id,
      expectedVersion: resumed.draft.version,
      answersByBlank: {},
      skippedBlankIds: [first.id, second.id],
      currentSegmentId: session.segments[1].id,
      audioPositionMs: 4000,
    });
    expect(saved.skippedBlankIds).toEqual([second.id]);
  });

  it('rejects stale session versions and unknown answers without changing history', () => {
    const { app, store, session } = setup();
    expect(() =>
      app.submitUnit({
        sessionId: session.session.id,
        expectedVersion: 99,
        submissionId: 'stale',
        answersByBlank: {},
      }),
    ).toThrow();
    expect(() =>
      app.submitUnit({
        sessionId: session.session.id,
        expectedVersion: session.session.version,
        submissionId: 'unknown',
        answersByBlank: { unrelated: 'dog' },
      }),
    ).toThrow();
    expect(store.readFullSnapshot().attempts).toHaveLength(0);
  });

  it('commits human classification and correction together, retaining immutable first answers', () => {
    const { app, store, session, blanks } = setup();
    const submitted = app.submitUnit({
      sessionId: session.session.id,
      expectedVersion: session.session.version,
      submissionId: 'correctable-unit',
      answersByBlank: { [blanks[0].id]: 'dog' },
    });
    const errors = app.getErrors({ learnerId: 'local' });
    const target = errors.find((e) => e.observation.attemptId === submitted.attempts[0].id)!;
    const other = errors.find((e) => e.observation.attemptId === submitted.attempts[1].id)!;
    const update = {
      observationId: target.observation.id,
      expectedVersion: target.analysis!.version,
      formLabels: [
        {
          tag: 'spelling_difference_candidate' as const,
          source: 'user' as const,
          status: 'confirmed' as const,
          confidence: 1,
          evidence: ['User changed the classification.'],
        },
      ],
    };
    const input = {
      attemptId: submitted.attempts[0].id,
      submissionId: 'correction',
      answersByBlank: { [blanks[0].id]: 'dogs' },
      analysisUpdates: [update],
    };
    const originalCount = store.readFullSnapshot().errorAnalyses.length;
    expect(() =>
      app.correctAttempt({
        ...input,
        analysisUpdates: [update, { ...update, observationId: other.observation.id }],
      }),
    ).toThrow();
    expect(store.readFullSnapshot().errorAnalyses).toHaveLength(originalCount);
    expect(store.readFullSnapshot().attemptCorrections).toHaveLength(0);
    const correction = app.correctAttempt(input);
    expect(app.correctAttempt(input).id).toBe(correction.id);
    expect(store.readFullSnapshot().attemptCorrections).toHaveLength(1);
    expect(store.readFullSnapshot().errorAnalyses).toHaveLength(originalCount + 1);
    const latest = app.getSessionDetail(session.session.id);
    expect(latest.attempts[0].outcomes[0].answer).toBe('dog');
    expect(latest.attempts[0].wrongBlankCount).toBe(1);
    expect(
      app.getErrors({ learnerId: 'local', attemptId: submitted.attempts[0].id })[0].analysis
        ?.formLabels[0].tag,
    ).toBe('spelling_difference_candidate');
  });

  it('allows repeated correction and reclassification, then hides a deleted error without changing its score', () => {
    const { app, store, session, blanks } = setup();
    const submitted = app.submitAttempt({
      sessionId: session.session.id,
      segmentId: session.segments[0].id,
      submissionId: 'repeatable-correction-attempt',
      answersByBlank: { [blanks[0].id]: 'dog' },
    });
    const observation = submitted.observations[0];
    const dueBeforeDelete = app.getDueReviews();
    expect(dueBeforeDelete).toHaveLength(1);

    app.correctAttempt({
      attemptId: submitted.attempt.id,
      submissionId: 'repeatable-correction-one',
      answersByBlank: { [blanks[0].id]: 'dogs' },
      analysisUpdates: [
        {
          observationId: observation.id,
          expectedVersion: 1,
          formLabels: [
            {
              tag: 'noun_plural_omission',
              source: 'user',
              status: 'confirmed',
              confidence: 1,
              evidence: ['首次订正确认'],
            },
          ],
          causeLabels: [
            {
              tag: 'known_but_unheard',
              source: 'user',
              status: 'confirmed',
              confidence: 1,
              evidence: ['首次订正确认'],
            },
          ],
        },
      ],
    });
    app.correctAttempt({
      attemptId: submitted.attempt.id,
      submissionId: 'repeatable-correction-two',
      answersByBlank: { [blanks[0].id]: 'dogs' },
      analysisUpdates: [
        {
          observationId: observation.id,
          expectedVersion: 2,
          formLabels: [
            {
              tag: 'spelling_difference_candidate',
              source: 'user',
              status: 'confirmed',
              confidence: 1,
              evidence: ['复查后改为拼写问题'],
            },
          ],
          causeLabels: [
            {
              tag: 'spelling_not_mastered',
              source: 'user',
              status: 'confirmed',
              confidence: 1,
              evidence: ['复查后修改原因'],
            },
          ],
        },
      ],
    });

    const sessionAfterCorrections = app.getSessionDetail(session.session.id);
    expect(sessionAfterCorrections.attempts[0]).toMatchObject({ wrongBlankCount: 1 });
    expect(sessionAfterCorrections.attempts[0].outcomes[0].answer).toBe('dog');
    expect(sessionAfterCorrections.corrections).toHaveLength(2);
    expect(
      app.getErrorGroups({ learnerId: 'local', kind: 'error_form' }).map((g) => g.key),
    ).not.toContain('noun_plural_omission');
    expect(
      app.getErrorGroups({ learnerId: 'local', kind: 'error_form' }).map((group) => group.key),
    ).toContain('spelling_difference_candidate');
    expect(
      app.getErrorGroups({ learnerId: 'local', kind: 'learning_cause' }).map((group) => group.key),
    ).toContain('spelling_not_mastered');
    expect(
      app
        .getErrorGroups({ learnerId: 'local', kind: 'lexical_item' })
        .find((group) => group.key === 'dog')?.correctionIds,
    ).toHaveLength(2);

    const deleted = app.deleteErrorObservation({ observationId: observation.id });
    expect(deleted.deletedAt).toBeTruthy();
    expect(app.deleteErrorObservation({ observationId: observation.id }).deletedAt).toBe(
      deleted.deletedAt,
    );
    expect(app.getErrors({ learnerId: 'local' })).toHaveLength(0);
    expect(app.getErrorGroups({ learnerId: 'local' })).toHaveLength(0);
    expect(app.getDueReviews()).toHaveLength(0);
    expect(store.readFullSnapshot().reviewCards[0]).toMatchObject({
      status: 'suspended',
      suspensionReason: 'error_record_deleted',
    });
    expect(app.getStats({ learnerId: 'local' })).toMatchObject({
      submittedBlankCount: 1,
      wrongBlankCount: 1,
      correctBlankCount: 0,
      distinctErrorObservationCount: 0,
      errorFormCounts: {},
      causeCounts: {},
    });
    expect(app.getErrors({ learnerId: 'local', includeDeleted: true })).toHaveLength(1);
  });
});
