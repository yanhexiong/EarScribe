import {
  createEmptyState,
  type AppState,
  type IdKind,
  type MaterialDetail,
  type UnitOfWork,
} from '@listening/contracts';
import {
  createLibraryLinguisticAnalyzer,
  createFsrsScheduler,
  ListeningApplication,
  MemoryUnitOfWork,
} from '../src/index.js';
import { SqliteStore } from '@listening/storage';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';

function fixture(groupsOnlyHistoryPort = false) {
  const directory = mkdtempSync(join(tmpdir(), 'listening-domain-scope-'));
  const filename = join(directory, 'listening.sqlite');
  const store = new SqliteStore<AppState>(filename, () =>
    createEmptyState({
      id: 'local',
      timeZone: 'Asia/Shanghai',
      createdAt: '2026-10-29T00:00:00.000Z',
    }),
  );
  let nextId = 0;
  let now = '2026-10-29T00:00:00.000Z';
  const app = new ListeningApplication({
    unitOfWork: store,
    clock: { now: () => now },
    ids: { next: (kind: IdKind) => `${kind}_${++nextId}` },
    scheduler: createFsrsScheduler(),
    linguistics: createLibraryLinguisticAnalyzer(),
    ...(groupsOnlyHistoryPort ? { errorHistory: { getGroups: () => [] } } : {}),
    learnerId: 'local',
  });
  return {
    app,
    store,
    tick() {
      now = new Date(Date.parse(now) + 1000).toISOString();
    },
    close() {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function addMaterial(app: ListeningApplication, title: string, text: string): MaterialDetail {
  return app.createMaterial({
    title,
    mediaId: `media_${title}`,
    durationMs: 5000,
    initialText: text,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: 0,
        timeEndMs: 4000,
        alignmentStatus: 'manual',
      },
    ],
  });
}

function addSession(app: ListeningApplication, detail: MaterialDetail) {
  const revision = app.publishRevision(detail.revision!.id, detail.revision!.version).revision!;
  const text = detail.segments[0]!.text;
  const start = text.lastIndexOf('dog');
  const draft = app.createExerciseDraft({
    materialId: detail.material.id,
    materialRevisionId: revision.id,
    segmentIds: [detail.segments[0]!.id],
    blanks: [
      {
        segmentId: detail.segments[0]!.id,
        startOffset: start,
        endOffset: start + 3,
        targetLemma: 'dog',
        partOfSpeechHint: 'noun',
        metadataSource: 'user',
      },
    ],
  });
  const version = app.publishExerciseVersion(
    draft.exerciseVersion.id,
    draft.exerciseVersion.version,
  );
  return {
    blank: draft.blanks[0]!,
    segment: detail.segments[0]!,
    version,
    session: app.startSession(version.id),
  };
}

describe('SQLite domain aggregate scopes', () => {
  it('retains the full history graph for a legacy group-only adapter', () => {
    const { app, close } = fixture(true);
    try {
      const first = addSession(app, addMaterial(app, 'First mistake', 'We saw a dog.'));
      const second = addSession(app, addMaterial(app, 'Second mistake', 'They found a dog.'));
      const firstAttempt = app.submitAttempt({
        sessionId: first.session.session.id,
        segmentId: first.segment.id,
        submissionId: 'first-mistake',
        answersByBlank: { [first.blank.id]: 'cat' },
      });
      app.submitAttempt({
        sessionId: second.session.session.id,
        segmentId: second.segment.id,
        submissionId: 'second-mistake',
        answersByBlank: { [second.blank.id]: 'fox' },
      });

      const errors = app.getErrors({ learnerId: 'local', limit: 1 });
      expect(errors).toHaveLength(1);
      expect(errors[0]!.relatedGroups[0]!.observationIds).toContain(
        firstAttempt.observations[0]!.id,
      );
      expect(errors[0]!.relatedGroups[0]!.occurrenceCount).toBe(2);
    } finally {
      close();
    }
  });

  it('projects material details and updates one revision without replacing another material or its history', () => {
    const { app, store, close } = fixture();
    try {
      const firstText = 'A small dog sleeps.';
      const secondText = 'This dog is kind.';
      const originalText = `${firstText} ${secondText}`;
      const first = app.createMaterial({
        title: 'First',
        initialText: originalText,
        initialSegments: [
          {
            text: firstText,
            textStartOffset: 0,
            textEndOffset: firstText.length,
            alignmentStatus: 'needs_review',
          },
          {
            text: secondText,
            textStartOffset: firstText.length + 1,
            textEndOffset: originalText.length,
            alignmentStatus: 'needs_review',
          },
        ],
      });
      const second = addMaterial(app, 'Second', 'We found a dog.');
      const secondSession = addSession(app, second);
      const parentRevision = first.revision!;
      const parentSegment = first.segments[0]!;
      store.runFullSnapshot((state) => {
        state.translations = [
          {
            revisionId: parentRevision.id,
            segmentId: parentSegment.id,
            text: '一只小狗在睡觉。',
            source: 'user',
            version: 1,
            updatedAt: '2026-10-29T00:00:00.000Z',
          },
        ];
      });

      const child = app.createRevision(first.material.id, {
        correctedText: originalText,
        transcriptKind: 'edited',
        segments: first.segments.map((segment) => ({
          text: segment.text,
          textStartOffset: segment.textStartOffset,
          textEndOffset: segment.textEndOffset,
          alignmentStatus: segment.alignmentStatus,
        })),
      });
      const updatedSecondText = 'That dog is kind.';
      const updatedText = `${firstText} ${updatedSecondText}`;
      const updated = app.updateRevision(child.id, child.version, {
        correctedText: updatedText,
        status: 'needs_review',
        segments: [
          {
            text: firstText,
            textStartOffset: 0,
            textEndOffset: firstText.length,
            alignmentStatus: 'needs_review',
          },
          {
            text: updatedSecondText,
            textStartOffset: firstText.length + 1,
            textEndOffset: updatedText.length,
            alignmentStatus: 'needs_review',
          },
        ],
      });

      const firstDetail = app.getMaterialDetail(first.material.id);
      const secondDetail = app.getMaterialDetail(second.material.id);
      const persisted = store.readFullSnapshot();
      expect(firstDetail.revision?.id).toBe(child.id);
      expect(firstDetail.segments.map((segment) => segment.text)).toEqual([
        firstText,
        updatedSecondText,
      ]);
      expect(updated.version).toBe(child.version + 1);
      expect(persisted.translations).toContainEqual(
        expect.objectContaining({
          revisionId: child.id,
          segmentId: firstDetail.segments[0]!.id,
          text: '一只小狗在睡觉。',
        }),
      );
      expect(secondDetail.material).toEqual(second.material);
      expect(secondDetail.segments).toEqual(second.segments);
      expect(app.getSessionDetail(secondSession.session.session.id).session).toEqual(
        secondSession.session.session,
      );
      expect(persisted.materials.map((material) => material.id).sort()).toEqual(
        [first.material.id, second.material.id].sort(),
      );
    } finally {
      close();
    }
  });

  it('keeps cross-material success history and reuses scoped submission receipts', () => {
    const { app, store, tick, close } = fixture();
    try {
      const first = addSession(app, addMaterial(app, 'Mistake context', 'We saw a dog.'));
      const second = addSession(app, addMaterial(app, 'Success context', 'They found a dog.'));
      const unused = addMaterial(app, 'Never practiced', 'An unrelated dog rests.');

      const mistaken = app.submitAttempt({
        sessionId: first.session.session.id,
        segmentId: first.segment.id,
        submissionId: 'wrong-on-first-material',
        answersByBlank: { [first.blank.id]: 'cat' },
      });
      expect(mistaken.observations).toHaveLength(1);
      tick();

      const successInput = {
        sessionId: second.session.session.id,
        segmentId: second.segment.id,
        submissionId: 'correct-on-second-material',
        answersByBlank: { [second.blank.id]: 'dog' },
      };
      const success = app.submitAttempt(successInput);
      expect(success.errorGroups).toEqual([]);
      const dogGroup = app
        .getErrorGroups({ learnerId: 'local', kind: 'lexical_item', key: 'dog' })
        .find((group) => group.kind === 'lexical_item' && group.key === 'dog');
      expect(dogGroup?.observationIds).toContain(mistaken.observations[0]!.id);
      expect(dogGroup?.independentSuccessAttemptIds).toContain(success.attempt.id);

      const replay = app.submitAttempt(successInput);
      expect(replay.idempotentReplay).toBe(true);
      expect(replay.attempt.id).toBe(success.attempt.id);
      const historical = store.read({
        aggregate: 'history',
        learnerId: 'local',
        view: 'groups',
      });
      expect(historical.materialRevisions.map((revision) => revision.id)).toContain(
        second.version.materialRevisionId,
      );
      expect(historical.exercises.map((exercise) => exercise.id)).toContain(
        second.version.exerciseId,
      );
      expect(historical.materials.map((material) => material.id)).not.toContain(unused.material.id);
      expect(historical.segments.map((segment) => segment.id)).not.toContain(
        unused.segments[0]!.id,
      );
      expect(store.readFullSnapshot().attempts).toHaveLength(2);
      expect(app.getSessionDetail(first.session.session.id).attempts).toHaveLength(1);
      expect(app.getSessionDetail(second.session.session.id).attempts).toHaveLength(1);
    } finally {
      close();
    }
  });

  it('matches the in-memory oracle for correct review evidence without an error observation', () => {
    const sqlite = fixture();
    const memoryUnit = new MemoryUnitOfWork(
      createEmptyState({
        id: 'local',
        timeZone: 'Asia/Shanghai',
        createdAt: '2026-10-29T00:00:00.000Z',
      }),
    );
    let memoryNow = '2026-10-29T00:00:00.000Z';
    let memoryId = 0;
    const memoryApp = new ListeningApplication({
      unitOfWork: memoryUnit,
      clock: { now: () => memoryNow },
      ids: { next: (kind: IdKind) => `${kind}_${++memoryId}` },
      scheduler: createFsrsScheduler(),
      linguistics: createLibraryLinguisticAnalyzer(),
      learnerId: 'local',
    });
    const tickMemory = () => {
      memoryNow = new Date(Date.parse(memoryNow) + 1000).toISOString();
    };

    const exercise = (app: ListeningApplication, unitOfWork: UnitOfWork, tick: () => void) => {
      const failed = addSession(app, addMaterial(app, 'Review error', 'We saw a dog.'));
      app.submitAttempt({
        sessionId: failed.session.session.id,
        segmentId: failed.segment.id,
        submissionId: 'wrong-review-context',
        answersByBlank: { [failed.blank.id]: 'cat' },
      });
      const reviewMaterial = addMaterial(app, 'Correct review only', 'The dog is here.');
      const reviewSession = addSession(app, reviewMaterial);
      tick();
      const item = app.createLearningItem({
        exerciseVersionId: reviewSession.version.id,
        blankId: reviewSession.blank.id,
        favorite: true,
      });
      const card = unitOfWork
        .read({ aggregate: 'learningItem', id: item.id, learnerId: 'local' })
        .reviewCards.find((candidate) => candidate.learningItemId === item.id);
      if (!card) throw new Error('learning item did not create a review card');
      const review = app.submitReviewAnswer({
        cardId: card.id,
        expectedCardVersion: card.version,
        submissionId: 'correct-review-only',
        answer: 'dog',
      });
      if (review.observation) throw new Error('a correct review unexpectedly created an error');
    };

    try {
      exercise(sqlite.app, sqlite.store, sqlite.tick);
      exercise(memoryApp, memoryUnit, tickMemory);

      const sqliteGroups = sqlite.app.getErrorGroups({
        learnerId: 'local',
        kind: 'lexical_item',
        key: 'dog',
      });
      const memoryGroups = memoryApp.getErrorGroups({
        learnerId: 'local',
        kind: 'lexical_item',
        key: 'dog',
      });
      expect(sqliteGroups).toEqual(memoryGroups);
      expect(sqliteGroups[0]?.successfulReviewAttemptIds).toHaveLength(1);
      expect(sqlite.app.getErrorGroups({ learnerId: 'local', key: '' })).toEqual(
        sqlite.app.getErrorGroups({ learnerId: 'local' }),
      );

      const sqliteErrors = sqlite.app.getErrors({ learnerId: 'local' });
      const memoryErrors = memoryApp.getErrors({ learnerId: 'local' });
      expect(sqliteErrors.map((entry) => entry.relatedGroups)).toEqual(
        memoryErrors.map((entry) => entry.relatedGroups),
      );
      expect(sqliteErrors[0]?.relatedGroups[0]?.successfulReviewAttemptIds).toEqual(
        sqliteGroups[0]?.successfulReviewAttemptIds,
      );
    } finally {
      sqlite.close();
    }
  });

  it('submits and replays one learning unit while retaining unrelated material rows', () => {
    const { app, store, close } = fixture();
    try {
      const first = addSession(app, addMaterial(app, 'Unit', 'We saw a dog.'));
      const other = addMaterial(app, 'Unrelated', 'They found a dog.');
      const input = {
        sessionId: first.session.session.id,
        expectedVersion: first.session.session.version,
        submissionId: 'whole-unit-submit',
        answersByBlank: { [first.blank.id]: '' },
      };
      const submitted = app.submitUnit(input);
      const replay = app.submitUnit(input);

      expect(submitted.session.status).toBe('completed');
      expect(submitted.attempts).toHaveLength(1);
      expect(replay.attempts.map((attempt) => attempt.id)).toEqual(
        submitted.attempts.map((attempt) => attempt.id),
      );
      expect(app.getMaterialDetail(other.material.id).segments).toEqual(other.segments);
      expect(store.readFullSnapshot().materials).toHaveLength(2);
      expect(store.readFullSnapshot().attempts).toHaveLength(1);
      expect(
        store
          .readFullSnapshot()
          .idempotencyReceipts.map((receipt) => receipt.operation)
          .sort(),
      ).toEqual(['dictation.submit', 'dictation.submit_unit']);
    } finally {
      close();
    }
  });
});
