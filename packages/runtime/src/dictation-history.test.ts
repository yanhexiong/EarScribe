import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEmptyState,
  type AppState,
  type ErrorGroupQuery,
  type IdKind,
} from '@listening/contracts';
import {
  createFsrsScheduler,
  createLibraryLinguisticAnalyzer,
  ListeningApplication,
  MemoryUnitOfWork,
  type LinguisticAnalyzerPort,
} from '@listening/domain';
import { SqliteStore, type StateRowChange } from '@listening/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { createHistoryIndex, type RuntimeHistoryIndex } from './history-index/index.js';
import { createDerivedDefinitions } from './derived-data.js';

const learner = {
  id: 'local',
  timeZone: 'Asia/Shanghai',
  createdAt: '2026-10-29T00:00:00.000Z',
};

const initialTime = '2026-10-29T00:00:00.000Z';
const directories: string[] = [];
const openStores: SqliteStore<AppState>[] = [];

afterEach(() => {
  for (const store of openStores.splice(0).reverse()) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

interface IdSequence {
  value: number;
}

interface ClockState {
  value: string;
}

interface Harness {
  memory: MemoryUnitOfWork;
  memoryApp: ListeningApplication;
  store: SqliteStore<AppState>;
  app: ListeningApplication;
  history: RuntimeHistoryIndex;
  analyzer: LinguisticAnalyzerPort;
  memoryIds: IdSequence;
  sqliteIds: IdSequence;
  clock: ClockState;
}

function createHarness(filename = ':memory:'): Harness {
  const state = createEmptyState(learner);
  const memory = new MemoryUnitOfWork(state);
  const memoryIds = { value: 0 };
  const sqliteIds = { value: 0 };
  const clock = { value: initialTime };
  const analyzer = createLibraryLinguisticAnalyzer({
    correct: (word) => new Set(['dog', 'dogs', 'run', 'runs', 'cat', 'cats']).has(word),
  });
  const history = createHistoryIndex();
  const store = new SqliteStore<AppState>(filename, () => createEmptyState(learner), {
    derivedDefinitions: createDerivedDefinitions(analyzer),
  });
  drainDerived(store);
  openStores.push(store);
  return {
    memory,
    memoryApp: createApplication(memory, analyzer, memoryIds, clock),
    store,
    app: createApplication(store, analyzer, sqliteIds, clock, {
      getGroups: (query) => store.readTransaction(() => history.getGroups(store.db, query)),
    }),
    history,
    analyzer,
    memoryIds,
    sqliteIds,
    clock,
  };
}

function createApplication(
  unitOfWork: MemoryUnitOfWork | SqliteStore<AppState>,
  analyzer: LinguisticAnalyzerPort,
  ids: IdSequence,
  clock: ClockState,
  errorHistory?: {
    getGroups(query: ErrorGroupQuery): ReturnType<ListeningApplication['getErrorGroups']>;
  },
): ListeningApplication {
  return new ListeningApplication({
    unitOfWork,
    clock: { now: () => clock.value },
    ids: { next: (kind: IdKind) => `${kind}_${++ids.value}` },
    scheduler: createFsrsScheduler(),
    linguistics: analyzer,
    errorHistory,
    learnerId: 'local',
  });
}

function compareMutation<Result>(
  harness: Harness,
  operation: (app: ListeningApplication) => Result,
): Result {
  const expected = operation(harness.memoryApp);
  const actual = operation(harness.app);
  expect(actual).toEqual(expected);
  expect(harness.store.readFullSnapshot()).toEqual(harness.memory.readFullSnapshot());
  expectIndexedGroups(harness);
  return actual;
}

function drainDerived(store: SqliteStore<AppState>): void {
  while (store.transaction(() => store.derivedRegistry.runBatch(store.db, 64))) {
    // Each batch commits independently so tests exercise restartable progress.
  }
}

function expectIndexedGroups(harness: Harness): void {
  const queries: ErrorGroupQuery[] = [
    { learnerId: 'local' },
    { learnerId: 'local', kind: 'lexical_item', key: 'dog', includeInvalidated: true },
    { learnerId: 'local', kind: 'error_form', key: 'noun_plural_omission', includeDeleted: true },
  ];
  for (const query of queries) {
    const expected = harness.memoryApp.getErrorGroups(query);
    const actual = harness.store.readTransaction(() =>
      harness.history.getGroups(harness.store.db, query),
    );
    expect(actual).toEqual(expected);
  }
}

function createExercise(
  harness: Harness,
  title: string,
  text: string,
  targets: readonly { answer: string; lemma: string; hint: 'noun' | 'verb' | 'adverb' }[],
) {
  const detail = compareMutation(harness, (app) =>
    app.createMaterial({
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
    }),
  );
  const revision = compareMutation(harness, (app) =>
    app.publishRevision(detail.revision!.id, detail.revision!.version),
  ).revision!;
  const segment = detail.segments[0]!;
  const blanks = targets.map(({ answer, lemma, hint }) => {
    const startOffset = text.indexOf(answer);
    return {
      segmentId: segment.id,
      startOffset,
      endOffset: startOffset + answer.length,
      targetLemma: lemma,
      partOfSpeechHint: hint,
      metadataSource: 'user' as const,
    };
  });
  const draft = compareMutation(harness, (app) =>
    app.createExerciseDraft({
      materialId: detail.material.id,
      materialRevisionId: revision.id,
      segmentIds: [segment.id],
      blanks,
    }),
  );
  const version = compareMutation(harness, (app) =>
    app.publishExerciseVersion(draft.exerciseVersion.id, draft.exerciseVersion.version),
  );
  const session = compareMutation(harness, (app) => app.startSession(version.id));
  return {
    detail,
    revision,
    segment,
    blanks: draft.blanks,
    version,
    session: session.session,
  };
}

function tick(harness: Harness): void {
  harness.clock.value = new Date(Date.parse(harness.clock.value) + 1000).toISOString();
}

describe('SQLite indexed dictation history matches the full-state oracle', () => {
  it('matches dictation, evidence, review, corrections, analysis, invalidation and target edits', () => {
    const harness = createHarness();
    try {
      const first = createExercise(harness, 'Same context', 'The dogs run quickly.', [
        { answer: 'dogs', lemma: 'dog', hint: 'noun' },
        { answer: 'run', lemma: 'run', hint: 'verb' },
        { answer: 'quickly', lemma: 'quickly', hint: 'adverb' },
      ]);
      const wrongInput = {
        sessionId: first.session.id,
        segmentId: first.segment.id,
        submissionId: 'first-wrong-submit',
        answersByBlank: {
          [first.blanks[0]!.id]: 'dog',
          [first.blanks[1]!.id]: '',
          [first.blanks[2]!.id]: '',
        },
        skippedBlankIds: [first.blanks[2]!.id],
      };
      const firstResult = compareMutation(harness, (app) => app.submitAttempt(wrongInput));
      expect(firstResult.outcomes.map((outcome) => outcome.state)).toEqual([
        'answered',
        'empty',
        'skipped',
      ]);
      expect(firstResult.observations).toHaveLength(3);

      const replay = compareMutation(harness, (app) => app.submitAttempt(wrongInput));
      expect(replay.idempotentReplay).toBe(true);

      tick(harness);
      const sameContextSession = compareMutation(harness, (app) =>
        app.startSession(first.version.id),
      );
      const sameContextSuccess = compareMutation(harness, (app) =>
        app.submitAttempt({
          sessionId: sameContextSession.session.id,
          segmentId: first.segment.id,
          submissionId: 'same-context-success',
          answersByBlank: {
            [first.blanks[0]!.id]: 'dogs',
            [first.blanks[1]!.id]: 'run',
            [first.blanks[2]!.id]: 'quickly',
          },
        }),
      );
      expect(sameContextSuccess.errorGroups).toEqual([]);
      const sameContextDogGroup = compareMutation(harness, (app) =>
        app.getErrorGroups({ learnerId: 'local', kind: 'lexical_item', key: 'dog' }),
      ).find((group) => group.kind === 'lexical_item' && group.key === 'dog');
      expect(sameContextDogGroup?.repeatedContextSuccessAttemptIds).toContain(
        sameContextSuccess.attempt.id,
      );

      tick(harness);
      const otherContext = createExercise(harness, 'Other context', 'Several dogs bark loudly.', [
        { answer: 'dogs', lemma: 'dog', hint: 'noun' },
      ]);
      const independentSuccess = compareMutation(harness, (app) =>
        app.submitAttempt({
          sessionId: otherContext.session.id,
          segmentId: otherContext.segment.id,
          submissionId: 'different-context-success',
          answersByBlank: { [otherContext.blanks[0]!.id]: 'dogs' },
        }),
      );
      expect(independentSuccess.errorGroups).toEqual([]);
      expect(
        compareMutation(harness, (app) =>
          app.getErrorGroups({ learnerId: 'local', kind: 'lexical_item', key: 'dog' }),
        ).find((group) => group.kind === 'lexical_item' && group.key === 'dog')
          ?.independentSuccessAttemptIds,
      ).toContain(independentSuccess.attempt.id);

      const beforeReviewState = harness.memory.readFullSnapshot();
      const dogObservation = firstResult.observations.find(
        (observation) => observation.blankId === first.blanks[0]!.id,
      )!;
      const dogItem = beforeReviewState.learningItems.find(
        (item) => item.id === dogObservation.learningItemId,
      )!;
      const dogCard = beforeReviewState.reviewCards.find(
        (card) => card.learningItemId === dogItem.id,
      )!;
      const due = harness.memoryApp.getDueReviews();
      expect(harness.app.getDueReviews().find((item) => item.card.id === dogCard.id)).toEqual(
        due.find((item) => item.card.id === dogCard.id),
      );

      tick(harness);
      const review = compareMutation(harness, (app) =>
        app.submitReviewAnswer({
          cardId: dogCard.id,
          expectedCardVersion: dogCard.version,
          submissionId: 'later-review-answer',
          answer: 'dogs',
        }),
      );
      expect(review.reviewAttempt.isCorrect).toBe(true);
      const reviewEvent = compareMutation(harness, (app) =>
        app.gradeReview({
          reviewAttemptId: review.reviewAttempt.id,
          expectedCardVersion: dogCard.version,
          submissionId: 'later-review-grade',
          rating: 'good',
        }),
      );
      expect(reviewEvent.scheduledCard.schedulerData).toEqual(
        harness.store.readFullSnapshot().reviewCards.find((card) => card.id === dogCard.id)
          ?.schedulerData,
      );

      const correction = compareMutation(harness, (app) =>
        app.correctAttempt({
          attemptId: firstResult.attempt.id,
          submissionId: 'first-attempt-correction',
          answersByBlank: { [first.blanks[0]!.id]: 'dogs' },
        }),
      );
      expect(correction.attemptId).toBe(firstResult.attempt.id);

      tick(harness);
      const analysis = compareMutation(harness, (app) =>
        app.confirmErrorAnalysis({
          observationId: dogObservation.id,
          expectedVersion: 1,
          lexicalKey: 'canine',
          formLabels: [
            {
              tag: 'noun_plural_omission',
              source: 'user',
              status: 'confirmed',
              confidence: null,
              evidence: [],
            },
          ],
          causeLabels: [
            {
              tag: 'known_but_unheard',
              source: 'user',
              status: 'confirmed',
              confidence: null,
              evidence: [],
            },
          ],
        }),
      );
      expect(analysis.lexicalKey).toBe('canine');
      expectIndexedGroups(harness);

      tick(harness);
      const invalidated = compareMutation(harness, (app) =>
        app.invalidateAttempt({
          attemptId: firstResult.attempt.id,
          reason: 'semantic oracle test',
        }),
      );
      expect(invalidated.every((observation) => observation.invalidatedAt !== null)).toBe(true);
      expect(
        harness.store.readTransaction(() =>
          harness.history.getGroups(harness.store.db, {
            learnerId: 'local',
            kind: 'lexical_item',
            key: 'canine',
            includeInvalidated: true,
          }),
        ),
      ).toEqual(
        harness.memoryApp.getErrorGroups({
          learnerId: 'local',
          kind: 'lexical_item',
          key: 'canine',
          includeInvalidated: true,
        }),
      );

      const deleted = compareMutation(harness, (app) =>
        app.deleteErrorObservation({ observationId: dogObservation.id }),
      );
      expect(deleted.deletedAt).not.toBeNull();
      expectIndexedGroups(harness);

      const editable = compareMutation(harness, (app) =>
        app.createMaterial({
          title: 'Editable target',
          mediaId: 'media_editable-target',
          durationMs: 5000,
          initialText: 'A cat sleeps.',
          initialSegments: [
            {
              text: 'A cat sleeps.',
              textStartOffset: 0,
              textEndOffset: 13,
              timeStartMs: 0,
              timeEndMs: 4000,
              alignmentStatus: 'manual',
            },
          ],
        }),
      );
      const editableSegment = editable.segments[0]!;
      const editableDraft = compareMutation(harness, (app) =>
        app.createExerciseDraft({
          materialId: editable.material.id,
          materialRevisionId: editable.revision!.id,
          segmentIds: [editableSegment.id],
          blanks: [
            {
              segmentId: editableSegment.id,
              startOffset: 2,
              endOffset: 5,
              targetLemma: 'cat',
              partOfSpeechHint: 'noun',
              metadataSource: 'user',
            },
          ],
        }),
      );
      const editedDraft = compareMutation(harness, (app) =>
        app.updateExerciseDraft(
          editableDraft.exerciseVersion.id,
          editableDraft.exerciseVersion.version,
          {
            materialRevisionId: editable.revision!.id,
            title: editableDraft.exerciseVersion.title,
            mode: editableDraft.exerciseVersion.mode,
            segmentIds: [editableSegment.id],
            blanks: [
              {
                segmentId: editableSegment.id,
                startOffset: 2,
                endOffset: 5,
                answer: 'cat',
                acceptedAnswers: [],
                targetLemma: 'feline',
                partOfSpeechHint: 'noun',
                metadataSource: 'user',
              },
            ],
            generationSettings: editableDraft.exerciseVersion.generationSettings,
            status: 'draft',
          },
        ),
      );
      compareMutation(harness, (app) =>
        app.publishRevision(editable.revision!.id, editable.revision!.version),
      );
      const editableVersion = compareMutation(harness, (app) =>
        app.publishExerciseVersion(
          editedDraft.exerciseVersion.id,
          editedDraft.exerciseVersion.version,
        ),
      );
      const editableSession = compareMutation(harness, (app) =>
        app.startSession(editableVersion.id),
      );
      const editedTargetSuccess = compareMutation(harness, (app) =>
        app.submitAttempt({
          sessionId: editableSession.session.id,
          segmentId: editableSegment.id,
          submissionId: 'edited-target-success',
          answersByBlank: { [editedDraft.blanks[0]!.id]: 'cat' },
        }),
      );
      expect(editedTargetSuccess.attempt.correctBlankCount).toBe(1);
      const editedTarget = harness.store.db
        .prepare('SELECT blank_id,lexical_key FROM history_targets WHERE blank_id=?')
        .get(editedDraft.blanks[0]!.id);
      expect(editedTarget?.lexical_key).toBe('feline');
      expect(
        harness.store.db
          .prepare(
            `SELECT blank_id,kind,key FROM history_successes
             WHERE source='dictation' AND source_id=? ORDER BY kind,key`,
          )
          .all(editedTargetSuccess.attempt.id),
      ).toEqual([{ blank_id: editedDraft.blanks[0]!.id, kind: 'lexical_item', key: 'feline' }]);
    } finally {
      harness.store.close();
      const storeIndex = openStores.indexOf(harness.store);
      if (storeIndex >= 0) openStores.splice(storeIndex, 1);
    }
  });

  it('rolls back source state and history projections when incremental projection fails', () => {
    const directory = mkdtempSync(join(tmpdir(), 'listening-history-rollback-'));
    directories.push(directory);
    const filename = join(directory, 'listening.sqlite');
    const initial = createEmptyState(learner);
    const memory = new MemoryUnitOfWork(initial);
    const clock = { value: initialTime };
    const memoryIds = { value: 0 };
    const sqliteIds = { value: 0 };
    const analyzer = createLibraryLinguisticAnalyzer({ correct: (word) => word === 'dog' });
    const history = createHistoryIndex();
    let failNextApply = false;
    const derivedDefinitions = createDerivedDefinitions(analyzer).map((definition) =>
      definition.name === 'history'
        ? {
            ...definition,
            apply(db: Parameters<typeof definition.apply>[0], changes: readonly StateRowChange[]) {
              if (failNextApply) {
                failNextApply = false;
                throw new Error('injected history projection failure');
              }
              definition.apply(db, changes);
            },
          }
        : definition,
    );
    const store = new SqliteStore<AppState>(filename, () => createEmptyState(learner), {
      derivedDefinitions,
    });
    openStores.push(store);
    drainDerived(store);
    const memoryApp = createApplication(memory, analyzer, memoryIds, clock);
    const app = createApplication(store, analyzer, sqliteIds, clock, {
      getGroups: (query) => store.readTransaction(() => history.getGroups(store.db, query)),
    });
    const harness: Harness = {
      memory,
      memoryApp,
      store,
      app,
      history,
      analyzer,
      memoryIds,
      sqliteIds,
      clock,
    };
    const scenario = createExercise(harness, 'Rollback', 'A dog runs.', [
      { answer: 'dog', lemma: 'dog', hint: 'noun' },
    ]);
    const beforeState = store.readFullSnapshot();
    const beforeTargets = store.db.prepare('SELECT * FROM history_targets ORDER BY blank_id').all();
    const beforeSuccesses = store.db
      .prepare('SELECT * FROM history_successes ORDER BY source,source_id,blank_id,kind,key')
      .all();

    failNextApply = true;
    expect(() =>
      app.submitAttempt({
        sessionId: scenario.session.id,
        segmentId: scenario.segment.id,
        submissionId: 'rollback-submit',
        answersByBlank: { [scenario.blanks[0]!.id]: 'cat' },
      }),
    ).toThrow('injected history projection failure');
    expect(store.readFullSnapshot()).toEqual(beforeState);
    expect(store.db.prepare('SELECT * FROM history_targets ORDER BY blank_id').all()).toEqual(
      beforeTargets,
    );
    expect(
      store.db
        .prepare('SELECT * FROM history_successes ORDER BY source,source_id,blank_id,kind,key')
        .all(),
    ).toEqual(beforeSuccesses);
    expect(memory.readFullSnapshot()).toEqual(beforeState);
  });

  it('keeps indexed history synchronized across reopened SQLite connections', () => {
    const directory = mkdtempSync(join(tmpdir(), 'listening-history-connections-'));
    directories.push(directory);
    const filename = join(directory, 'listening.sqlite');
    const harness = createHarness(filename);
    const first = createExercise(harness, 'Connection history', 'The dogs bark.', [
      { answer: 'dogs', lemma: 'dog', hint: 'noun' },
    ]);
    const sameContextSession = compareMutation(harness, (app) =>
      app.startSession(first.version.id),
    );
    harness.store.close();
    const initialStoreIndex = openStores.indexOf(harness.store);
    if (initialStoreIndex >= 0) openStores.splice(initialStoreIndex, 1);

    const firstHistory = createHistoryIndex();
    const secondStore = new SqliteStore<AppState>(filename, () => createEmptyState(learner), {
      derivedDefinitions: createDerivedDefinitions(harness.analyzer),
    });
    openStores.push(secondStore);
    const secondHistory = createHistoryIndex();
    const secondStoreWithHistory = new SqliteStore<AppState>(
      filename,
      () => createEmptyState(learner),
      { derivedDefinitions: createDerivedDefinitions(harness.analyzer) },
    );
    openStores.push(secondStoreWithHistory);
    const firstApp = createApplication(
      secondStore,
      harness.analyzer,
      harness.sqliteIds,
      harness.clock,
      {
        getGroups: (query) =>
          secondStore.readTransaction(() => firstHistory.getGroups(secondStore.db, query)),
      },
    );
    const secondApp = createApplication(
      secondStoreWithHistory,
      harness.analyzer,
      harness.sqliteIds,
      harness.clock,
      {
        getGroups: (query) =>
          secondStoreWithHistory.readTransaction(() =>
            secondHistory.getGroups(secondStoreWithHistory.db, query),
          ),
      },
    );
    const wrongInput = {
      sessionId: first.session.id,
      segmentId: first.segment.id,
      submissionId: 'connection-wrong',
      answersByBlank: { [first.blanks[0]!.id]: 'cat' },
    };
    const expectedWrong = harness.memoryApp.submitAttempt(wrongInput);
    expect(firstApp.submitAttempt(wrongInput)).toEqual(expectedWrong);
    expect(secondStoreWithHistory.readFullSnapshot()).toEqual(harness.memory.readFullSnapshot());

    const successInput = {
      sessionId: sameContextSession.session.id,
      segmentId: first.segment.id,
      submissionId: 'connection-success',
      answersByBlank: { [first.blanks[0]!.id]: 'dogs' },
    };
    const expectedSuccess = harness.memoryApp.submitAttempt(successInput);
    expect(secondApp.submitAttempt(successInput)).toEqual(expectedSuccess);
    expect(secondStore.readFullSnapshot()).toEqual(harness.memory.readFullSnapshot());
    const groupQuery = { learnerId: 'local', kind: 'lexical_item' as const, key: 'dog' };
    expect(
      secondStore.readTransaction(() => firstHistory.getGroups(secondStore.db, groupQuery)),
    ).toEqual(harness.memoryApp.getErrorGroups(groupQuery));
    expect(
      secondStoreWithHistory.readTransaction(() =>
        secondHistory.getGroups(secondStoreWithHistory.db, groupQuery),
      ),
    ).toEqual(harness.memoryApp.getErrorGroups(groupQuery));
  });
});
