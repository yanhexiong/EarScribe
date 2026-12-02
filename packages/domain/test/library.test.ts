import type {
  AppState,
  Blank,
  Clock,
  Exercise,
  ExerciseVersion,
  IdGenerator,
  IdKind,
  LearningItem,
  Material,
  MaterialRevision,
  ReviewAttempt,
  ReviewCard,
  ReviewEvent,
  Segment,
  StudySession,
} from '@listening/contracts';
import { createEmptyState } from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { DomainError, LibraryApplication, MemoryUnitOfWork } from '../src/index.js';

class TestClock implements Clock {
  constructor(public value = '2026-09-28T17:00:00.000Z') {}
  now(): string {
    return this.value;
  }
}

class TestIds implements IdGenerator {
  private count = 0;
  next(kind: IdKind): string {
    this.count += 1;
    return `${kind}_${this.count}`;
  }
}

function initialState(timeZone = 'Asia/Shanghai'): AppState {
  return createEmptyState({ id: 'learner', timeZone, createdAt: '2026-09-28T00:00:00.000Z' });
}

function makeApp(state = initialState(), clock = new TestClock()) {
  const unitOfWork = new MemoryUnitOfWork(state);
  const app = new LibraryApplication({
    unitOfWork,
    clock,
    ids: new TestIds(),
    learnerId: 'learner',
  });
  return { app, clock, unitOfWork };
}

interface UnitFixture {
  materialId: string;
  revisionId: string;
  exerciseId: string;
  exerciseVersionId: string;
  segmentId: string;
  blankIds: string[];
}

function addPublishedUnit(
  state: AppState,
  suffix: string,
  options: {
    durationMs?: number;
    title?: string;
    revisionStatus?: MaterialRevision['status'];
  } = {},
): UnitFixture {
  const materialId = `material_${suffix}`;
  const revisionId = `revision_${suffix}`;
  const exerciseId = `exercise_${suffix}`;
  const exerciseVersionId = `exercise_version_${suffix}`;
  const segmentId = `segment_${suffix}`;
  const durationMs = options.durationMs ?? 15_000;
  const material: Material = {
    id: materialId,
    learnerId: 'learner',
    title: `Material ${suffix}`,
    source: 'manual',
    sourceItemId: null,
    sourceUrl: null,
    series: null,
    chapter: null,
    narrator: null,
    language: 'en',
    difficulty: null,
    intendedUse: 'personal',
    mediaId: `media_${suffix}`,
    durationMs,
    currentRevisionId: revisionId,
    createdAt: '2026-09-27T00:00:00.000Z',
    updatedAt: '2026-09-27T00:00:00.000Z',
    archivedAt: null,
  };
  const revision: MaterialRevision = {
    id: revisionId,
    materialId,
    revisionNumber: 1,
    parentRevisionId: null,
    version: 1,
    rawText: null,
    transcriptText: null,
    correctedText: `A sentence for ${suffix}.`,
    transcriptKind: 'provided',
    status: options.revisionStatus ?? 'ready',
    createdAt: '2026-09-27T00:00:00.000Z',
    publishedAt: options.revisionStatus === 'draft' ? null : '2026-09-27T00:01:00.000Z',
    archivedAt: null,
  };
  const segment: Segment = {
    id: segmentId,
    revisionId,
    ordinal: 0,
    text: `A sentence for ${suffix}.`,
    textStartOffset: 0,
    textEndOffset: `A sentence for ${suffix}.`.length,
    timeStartMs: 0,
    timeEndMs: durationMs,
    alignmentStatus: 'aligned',
    excludedFromExercises: false,
    createdAt: '2026-09-27T00:00:00.000Z',
  };
  const exercise: Exercise = {
    id: exerciseId,
    learnerId: 'learner',
    materialId,
    createdAt: '2026-09-27T00:00:00.000Z',
    archivedAt: null,
  };
  const blankIds = [`blank_${suffix}`];
  const blank: Blank = {
    id: blankIds[0]!,
    exerciseVersionId,
    segmentId,
    startOffset: 2,
    endOffset: 10,
    answer: 'sentence',
    acceptedAnswers: [],
    targetLemma: null,
    partOfSpeechHint: 'unknown',
    metadataSource: null,
  };
  const exerciseVersion: ExerciseVersion = {
    id: exerciseVersionId,
    exerciseId,
    versionNumber: 1,
    version: 1,
    materialRevisionId: revisionId,
    title: options.title ?? `Exercise ${suffix}`,
    mode: 'manual',
    status: 'ready',
    segmentIds: [segmentId],
    blankIds,
    generationSettings: {},
    createdAt: '2026-09-27T00:00:00.000Z',
    publishedAt: '2026-09-27T00:02:00.000Z',
  };
  state.materials.push(material);
  state.materialRevisions.push(revision);
  state.segments.push(segment);
  state.exercises.push(exercise);
  state.exerciseVersions.push(exerciseVersion);
  state.blanks.push(blank);
  return { materialId, revisionId, exerciseId, exerciseVersionId, segmentId, blankIds };
}

function addPublishedExerciseVersion(state: AppState, unit: UnitFixture, suffix: string): string {
  const base = state.exerciseVersions.find((version) => version.id === unit.exerciseVersionId)!;
  const baseExercise = state.exercises.find((exercise) => exercise.id === base.exerciseId)!;
  const exerciseId = `exercise_${suffix}`;
  const exerciseVersionId = `exercise_version_${suffix}`;
  const blankId = `blank_${suffix}`;
  state.exercises.push({ ...baseExercise, id: exerciseId });
  state.blanks.push({
    ...state.blanks.find((blank) => blank.id === unit.blankIds[0])!,
    id: blankId,
    exerciseVersionId,
  });
  state.exerciseVersions.push({
    ...base,
    id: exerciseVersionId,
    exerciseId,
    title: `Exercise ${suffix}`,
    blankIds: [blankId],
  });
  return exerciseVersionId;
}

function addReviewCard(
  state: AppState,
  unit: UnitFixture,
  suffix: string,
  dueAt: string,
): ReviewCard {
  const item: LearningItem = {
    id: `item_${suffix}`,
    learnerId: 'learner',
    version: 1,
    contextKey: `context_${suffix}`,
    exerciseVersionId: unit.exerciseVersionId,
    segmentId: unit.segmentId,
    blankId: unit.blankIds[0]!,
    targetText: 'sentence',
    lexicalKey: 'sentence',
    favorite: true,
    paused: false,
    createdAt: '2026-09-27T00:00:00.000Z',
    updatedAt: '2026-09-27T00:00:00.000Z',
    archivedAt: null,
  };
  const card: ReviewCard = {
    id: `card_${suffix}`,
    learnerId: 'learner',
    learningItemId: item.id,
    status: 'review',
    suspensionReason: null,
    suspendedFromStatus: null,
    version: 3,
    dueAt,
    schedulerData: {},
    createdAt: '2026-09-27T00:00:00.000Z',
    updatedAt: '2026-09-27T00:00:00.000Z',
    archivedAt: null,
  };
  state.learningItems.push(item);
  state.reviewCards.push(card);
  return card;
}

function createShelfWithUnit(app: LibraryApplication, fixture: UnitFixture, title = 'Shelf') {
  const shelf = app.createShelf({ title, kind: 'book' });
  return app.addEntry(shelf.shelf.id, {
    expectedVersion: shelf.shelf.version,
    title: fixture.materialId,
    kind: 'unit',
    materialRevisionId: fixture.revisionId,
    exerciseVersionId: fixture.exerciseVersionId,
  });
}

function addSession(
  state: AppState,
  id: string,
  exerciseVersionId: string,
  status: StudySession['status'],
): StudySession {
  const session: StudySession = {
    id,
    learnerId: 'learner',
    exerciseVersionId,
    status,
    currentSegmentId: null,
    startedAt: '2026-09-28T17:05:00.000Z',
    completedAt: status === 'completed' ? '2026-09-28T17:10:00.000Z' : null,
    version: 2,
  };
  state.sessions.push(session);
  return session;
}

describe('LibraryApplication', () => {
  it('reads legacy snapshots without library state and initializes it on the first write', () => {
    const state = initialState();
    delete state.library;
    const { app, unitOfWork } = makeApp(state);

    expect(app.listShelves()).toEqual([]);
    expect(app.getPlanSettings()).toEqual({
      version: 0,
      dailyMinutes: 20,
      shelfIds: [],
      includeReviews: true,
      prioritizeOverdueErrors: true,
      workloadPreset: 'standard',
      dailyReviewCount: 10,
      dailyDictationCount: 2,
    });
    app.createShelf({ title: 'Reading', kind: 'book' });

    expect(unitOfWork.read().library?.shelves).toHaveLength(1);
  });

  it('creates a plan on first read and rolls it over once at learner-local midnight', () => {
    const state = initialState();
    const unit = addPublishedUnit(state, 'standalone');
    const clock = new TestClock('2026-09-28T15:59:59.000Z');
    const { app, unitOfWork } = makeApp(state, clock);
    const first = app.getTodayPlan();
    expect(first.date).toBe('2026-09-28');
    expect(first.tasks).toMatchObject([
      {
        kind: 'study',
        exerciseVersionId: unit.exerciseVersionId,
        shelfId: null,
        status: 'pending',
      },
    ]);
    const stateVersion = unitOfWork.read().stateVersion;
    expect(app.getTodayPlan()).toEqual(first);
    expect(unitOfWork.read().stateVersion).toBe(stateVersion);
    clock.value = '2026-09-28T16:00:00.000Z';
    const second = app.getTodayPlan();
    expect(second.date).toBe('2026-09-29');
    expect(second.id).not.toBe(first.id);
    expect(app.getTodayPlan()).toEqual(second);
    expect(unitOfWork.read().library?.plans).toHaveLength(2);
  });

  it('automatically rebalances unstarted work and keeps started and completed task provenance', () => {
    const state = initialState();
    const first = addPublishedUnit(state, 'first-workload');
    const second = addPublishedUnit(state, 'second-workload');
    addPublishedUnit(state, 'third-workload');
    const { app, unitOfWork } = makeApp(state);
    const settings = app.updatePlanSettings({ expectedVersion: 0, workloadPreset: 'intensive' });
    expect(settings).toMatchObject({ dailyReviewCount: 20, dailyDictationCount: 3 });
    const original = app.getTodayPlan();
    expect(original.tasks).toHaveLength(3);

    unitOfWork.run((working) => {
      addSession(working, 'active-workload', first.exerciseVersionId, 'in_progress');
      addSession(working, 'done-workload', second.exerciseVersionId, 'completed');
    });
    const updated = app.updatePlanSettings({
      expectedVersion: settings.version,
      workloadPreset: 'custom',
      dailyReviewCount: 0,
      dailyDictationCount: 0,
    });
    const after = app.getTodayPlan();
    expect(after.id).toBe(original.id);
    expect(after.version).toBe(original.version + 1);
    expect(after.settingsVersion).toBe(updated.version);
    expect(after.tasks).toEqual([
      { ...original.tasks[0], status: 'in_progress', sessionId: 'active-workload' },
      { ...original.tasks[1], status: 'completed', sessionId: 'done-workload' },
    ]);
    expect(app.getTodayPlan()).toEqual(after);
  });

  it('prioritizes older due cards and repeated wrong answers within the same overdue period', () => {
    const state = initialState();
    const unit = addPublishedUnit(state, 'review-priority');
    const old = addReviewCard(state, unit, 'old', '2026-09-25T12:00:00.000Z');
    const earlier = addReviewCard(state, unit, 'earlier-today', '2026-09-28T12:00:00.000Z');
    const frequent = addReviewCard(state, unit, 'frequent', '2026-09-28T13:00:00.000Z');
    addReviewCard(state, unit, 'future', '2026-09-30T13:00:00.000Z');
    for (const id of ['first-mistake', 'second-mistake']) {
      state.errorObservations.push({
        id,
        learnerId: 'learner',
        learningItemId: frequent.learningItemId,
        source: 'dictation',
        attemptId: null,
        reviewAttemptId: null,
        blankId: unit.blankIds[0]!,
        canonicalAnswer: 'sentence',
        rawAnswer: '',
        responseState: 'empty',
        context: {
          materialId: unit.materialId,
          materialRevisionId: unit.revisionId,
          exerciseVersionId: unit.exerciseVersionId,
          segmentId: unit.segmentId,
          segmentText: 'Sample sentence.',
          timeStartMs: null,
          timeEndMs: null,
          blankStartOffset: 7,
          blankEndOffset: 15,
        },
        observedAt: '2026-09-27T00:00:00.000Z',
        invalidatedAt: null,
        invalidationReason: null,
      });
    }
    const { app } = makeApp(state);
    const settings = app.updatePlanSettings({
      expectedVersion: 0,
      dailyReviewCount: 2,
      dailyDictationCount: 0,
    });
    expect(app.getTodayPlan().tasks.map((task) => task.reviewCardId)).toEqual([
      old.id,
      frequent.id,
    ]);
    app.updatePlanSettings({ expectedVersion: settings.version, prioritizeOverdueErrors: false });
    expect(app.getPlanSettings().prioritizeOverdueErrors).toBe(false);
    expect(app.getTodayPlan().tasks.map((task) => task.reviewCardId)).toEqual([old.id, earlier.id]);
  });

  it('requires a ready published revision and lists only usable revisions and exercises', () => {
    const state = initialState();
    const ready = addPublishedUnit(state, 'ready');
    const draft = addPublishedUnit(state, 'draft', { revisionStatus: 'draft' });
    const { app } = makeApp(state);
    const shelf = app.createShelf({ title: 'Reader', kind: 'book' });

    expect(() =>
      app.addEntry(shelf.shelf.id, {
        expectedVersion: shelf.shelf.version,
        title: 'Draft item',
        kind: 'unit',
        materialRevisionId: draft.revisionId,
      }),
    ).toThrowError(expect.objectContaining({ code: 'validation_error' }));

    app.addEntry(shelf.shelf.id, {
      expectedVersion: shelf.shelf.version,
      title: 'Ready item',
      kind: 'unit',
      materialRevisionId: ready.revisionId,
    });
    expect(app.listMaterialOptions().map((option) => option.revisionId)).toContain(
      ready.revisionId,
    );
    expect(app.listMaterialOptions().map((option) => option.revisionId)).not.toContain(
      draft.revisionId,
    );
  });

  it('sorts entries depth first and enforces parent, cycle, deletion, and shelf-version rules', () => {
    const state = initialState();
    const unit = addPublishedUnit(state, 'tree');
    const otherUnit = addPublishedUnit(state, 'root');
    const { app } = makeApp(state);
    const shelf = app.createShelf({ title: 'Directory', kind: 'collection' });
    let version = shelf.shelf.version;
    const outer = app.addEntry(shelf.shelf.id, {
      expectedVersion: version,
      title: 'Outer',
      kind: 'section',
    });
    version = outer.shelf.version;
    const nested = app.addEntry(shelf.shelf.id, {
      expectedVersion: version,
      parentId: outer.entries[0]!.id,
      title: 'Nested',
      kind: 'section',
    });
    version = nested.shelf.version;
    const unitEntry = app.addEntry(shelf.shelf.id, {
      expectedVersion: version,
      parentId: nested.entries.find((entry) => entry.title === 'Nested')!.id,
      title: 'Unit',
      kind: 'unit',
      materialRevisionId: unit.revisionId,
      exerciseVersionId: unit.exerciseVersionId,
    });
    version = unitEntry.shelf.version;
    const top = app.addEntry(shelf.shelf.id, {
      expectedVersion: version,
      title: 'Top unit',
      kind: 'unit',
      materialRevisionId: otherUnit.revisionId,
      exerciseVersionId: otherUnit.exerciseVersionId,
    });
    const outerId = top.entries.find((entry) => entry.title === 'Outer')!.id;
    const nestedId = top.entries.find((entry) => entry.title === 'Nested')!.id;
    const unitId = top.entries.find((entry) => entry.title === 'Unit')!.id;

    expect(top.entries.map((entry) => entry.title)).toEqual([
      'Outer',
      'Nested',
      'Unit',
      'Top unit',
    ]);
    expect(() => app.removeEntry(shelf.shelf.id, outerId, top.shelf.version)).toThrowError(
      expect.objectContaining({ code: 'conflict' }),
    );
    expect(() =>
      app.updateEntry(shelf.shelf.id, outerId, {
        expectedVersion: top.shelf.version,
        parentId: nestedId,
      }),
    ).toThrowError(expect.objectContaining({ code: 'validation_error' }));
    expect(() =>
      app.updateEntry(shelf.shelf.id, unitId, {
        expectedVersion: top.shelf.version - 1,
        title: 'Stale',
      }),
    ).toThrowError(expect.objectContaining({ code: 'conflict' }));
    const moved = app.updateEntry(shelf.shelf.id, unitId, {
      expectedVersion: top.shelf.version,
      parentId: null,
      position: 0,
    });
    expect(moved.entries.map((entry) => entry.title)).toEqual([
      'Unit',
      'Outer',
      'Nested',
      'Top unit',
    ]);
  });

  it('deduplicates exercise versions across shelves and uses the learner time zone for today', () => {
    const state = initialState('Asia/Shanghai');
    const unit = addPublishedUnit(state, 'dedupe');
    const { app } = makeApp(state, new TestClock('2026-09-28T17:00:00.000Z'));
    createShelfWithUnit(app, unit, 'First');
    createShelfWithUnit(app, unit, 'Second');

    const plan = app.generateTodayPlan();
    expect(plan.date).toBe('2026-09-29');
    expect(plan.tasks.filter((task) => task.kind === 'study')).toHaveLength(1);
  });

  it('schedules due reviews first, fits whole units to the remaining budget, and starts an overlong first unit', () => {
    const state = initialState();
    const reviewUnit = addPublishedUnit(state, 'review-source');
    const tooLong = addPublishedUnit(state, 'long', { durationMs: 30_000 });
    const short = addPublishedUnit(state, 'short', { durationMs: 5_000 });
    const unrelated = addPublishedUnit(state, 'unrelated');
    addReviewCard(state, reviewUnit, 'due-late', '2026-09-28T16:00:00.000Z');
    addReviewCard(state, reviewUnit, 'due-early', '2026-09-28T15:00:00.000Z');
    addReviewCard(state, unrelated, 'not-selected', '2026-09-28T14:00:00.000Z');
    const { app } = makeApp(state);
    const shelf = app.createShelf({ title: 'Plan', kind: 'book' });
    let version = shelf.shelf.version;
    for (const fixture of [reviewUnit, tooLong, short]) {
      const detail = app.addEntry(shelf.shelf.id, {
        expectedVersion: version,
        title: fixture.materialId,
        kind: 'unit',
        materialRevisionId: fixture.revisionId,
        exerciseVersionId: fixture.exerciseVersionId,
      });
      version = detail.shelf.version;
    }
    app.updatePlanSettings({
      expectedVersion: 0,
      dailyMinutes: 5,
      shelfIds: [shelf.shelf.id],
      includeReviews: true,
    });

    const plan = app.generateTodayPlan();
    expect(plan.tasks.slice(0, 2).map((task) => task.reviewCardId)).toEqual([
      'card_due-early',
      'card_due-late',
    ]);
    expect(plan.tasks.some((task) => task.reviewCardId === 'card_not-selected')).toBe(false);
    expect(plan.estimatedMinutes).toBeLessThanOrEqual(5);
    expect(
      plan.tasks.filter((task) => task.kind === 'study').map((task) => task.exerciseVersionId),
    ).toEqual([reviewUnit.exerciseVersionId, tooLong.exerciseVersionId]);
    expect(plan.tasks.some((task) => task.exerciseVersionId === short.exerciseVersionId)).toBe(
      false,
    );

    const emptyState = initialState();
    const onlyLong = addPublishedUnit(emptyState, 'only-long', { durationMs: 200_000 });
    const { app: longApp } = makeApp(emptyState);
    createShelfWithUnit(longApp, onlyLong);
    longApp.updatePlanSettings({
      expectedVersion: 0,
      dailyMinutes: 5,
      shelfIds: [],
      includeReviews: false,
    });
    expect(longApp.generateTodayPlan().tasks[0]?.estimatedMinutes).toBeGreaterThan(5);
  });

  it('preserves started and completed tasks on regeneration, while start alone never completes study', () => {
    const state = initialState();
    const first = addPublishedUnit(state, 'active');
    const second = addPublishedUnit(state, 'completed');
    const { app, unitOfWork } = makeApp(state);
    const shelf = app.createShelf({ title: 'Recovery', kind: 'book' });
    let version = shelf.shelf.version;
    for (const fixture of [first, second]) {
      const detail = app.addEntry(shelf.shelf.id, {
        expectedVersion: version,
        title: fixture.materialId,
        kind: 'unit',
        materialRevisionId: fixture.revisionId,
        exerciseVersionId: fixture.exerciseVersionId,
      });
      version = detail.shelf.version;
    }
    const plan = app.generateTodayPlan();
    const firstEntry = app
      .getShelf(shelf.shelf.id)
      .entries.find((entry) => entry.materialRevisionId === first.revisionId)!;
    const target = app.getStudyTarget(shelf.shelf.id, firstEntry.id);
    expect(target.activeSessionId).toBeNull();
    expect(
      app.getTodayPlan()?.tasks.find((task) => task.exerciseVersionId === first.exerciseVersionId)
        ?.status,
    ).toBe('pending');
    const secondTask = plan.tasks.find(
      (task) => task.exerciseVersionId === second.exerciseVersionId,
    )!;

    unitOfWork.run((working) => {
      addSession(working, 'session_active', first.exerciseVersionId, 'in_progress');
      addSession(working, 'session_completed', second.exerciseVersionId, 'completed');
    });
    expect(app.getStudyTarget(shelf.shelf.id, firstEntry.id).activeSessionId).toBe(
      'session_active',
    );
    const before = app.getTodayPlan()!;
    expect(
      before.tasks.find((task) => task.exerciseVersionId === first.exerciseVersionId)?.status,
    ).toBe('in_progress');
    expect(before.tasks.find((task) => task.id === secondTask.id)?.status).toBe('completed');

    const regenerated = app.generateTodayPlan({
      regenerate: true,
      expectedVersion: before.version,
    });
    expect(regenerated.tasks.map((task) => task.id)).toContain(
      before.tasks.find((task) => task.exerciseVersionId === first.exerciseVersionId)!.id,
    );
    expect(regenerated.tasks.map((task) => task.id)).toContain(secondTask.id);
    expect(
      regenerated.tasks.find((task) => task.exerciseVersionId === first.exerciseVersionId)?.status,
    ).toBe('in_progress');
    expect(regenerated.tasks.find((task) => task.id === secondTask.id)?.status).toBe('completed');
  });

  it('marks a review in progress after its answer and completed only after a matching review event', () => {
    const state = initialState();
    const unit = addPublishedUnit(state, 'review-state');
    const card = addReviewCard(state, unit, 'state', '2026-09-28T16:00:00.000Z');
    const { app, unitOfWork } = makeApp(state);
    const shelf = createShelfWithUnit(app, unit);
    app.updatePlanSettings({
      expectedVersion: 0,
      dailyMinutes: 5,
      shelfIds: [],
      includeReviews: true,
    });
    const plan = app.generateTodayPlan();
    const reviewTask = plan.tasks.find((task) => task.kind === 'review')!;
    const answer: ReviewAttempt = {
      id: 'review_attempt_1',
      learnerId: 'learner',
      cardId: card.id,
      cardVersion: card.version,
      submissionId: 'review-answer-1',
      answer: 'sentence',
      skipped: false,
      isCorrect: true,
      suggestedRating: 'good',
      observedAt: '2026-09-28T17:01:00.000Z',
    };
    unitOfWork.run((working) => working.reviewAttempts.push(answer));
    expect(app.getTodayPlan()?.tasks.find((task) => task.id === reviewTask.id)?.status).toBe(
      'in_progress',
    );
    expect(app.getTodayPlan()?.completedCount).toBe(0);

    const nextCard: ReviewCard = {
      ...card,
      version: card.version + 1,
      dueAt: '2026-09-29T17:01:00.000Z',
    };
    const event: ReviewEvent = {
      id: 'review_event_1',
      reviewAttemptId: answer.id,
      cardId: card.id,
      priorCardVersion: card.version,
      rating: 'good',
      scheduledCard: nextCard,
      submissionId: 'review-grade-1',
      reviewedAt: '2026-09-28T17:02:00.000Z',
    };
    unitOfWork.run((working) => {
      working.reviewCards[0] = nextCard;
      working.reviewEvents.push(event);
    });
    expect(app.getTodayPlan()?.tasks.find((task) => task.id === reviewTask.id)?.status).toBe(
      'completed',
    );
    expect(app.getTodayPlan()?.completedCount).toBe(1);
    app.removeShelf(shelf.shelf.id, shelf.shelf.version);
    expect(app.getTodayPlan()?.tasks.find((task) => task.id === reviewTask.id)?.status).toBe(
      'completed',
    );
  });

  it('preserves completed plan history after shelf removal and marks unfinished references unavailable', () => {
    const state = initialState();
    const completedUnit = addPublishedUnit(state, 'removed-completed');
    const pendingUnit = addPublishedUnit(state, 'removed-pending');
    const { app, unitOfWork } = makeApp(state);
    const shelf = app.createShelf({ title: 'Removed', kind: 'book' });
    const first = app.addEntry(shelf.shelf.id, {
      expectedVersion: shelf.shelf.version,
      title: 'Completed',
      kind: 'unit',
      materialRevisionId: completedUnit.revisionId,
      exerciseVersionId: completedUnit.exerciseVersionId,
    });
    const latest = app.addEntry(shelf.shelf.id, {
      expectedVersion: first.shelf.version,
      title: 'Pending',
      kind: 'unit',
      materialRevisionId: pendingUnit.revisionId,
      exerciseVersionId: pendingUnit.exerciseVersionId,
    });
    const plan = app.generateTodayPlan();
    unitOfWork.run((working) => {
      addSession(
        working,
        'session_removed_completed',
        completedUnit.exerciseVersionId,
        'completed',
      );
    });
    app.removeShelf(shelf.shelf.id, latest.shelf.version);

    const afterRemoval = app.getTodayPlan()!;
    expect(
      afterRemoval.tasks.find((task) => task.exerciseVersionId === completedUnit.exerciseVersionId)
        ?.status,
    ).toBe('completed');
    expect(
      afterRemoval.tasks.find((task) => task.exerciseVersionId === pendingUnit.exerciseVersionId)
        ?.status,
    ).toBe('unavailable');
    expect(afterRemoval.completedCount).toBe(1);
    expect(plan.tasks).toHaveLength(2);
  });

  it('keeps started tasks on a replaced exercise and schedules the new version on regeneration', () => {
    const state = initialState();
    const unit = addPublishedUnit(state, 'replacement');
    const replacementVersionId = addPublishedExerciseVersion(state, unit, 'replacement-new');
    const { app, unitOfWork } = makeApp(state);
    const shelf = createShelfWithUnit(app, unit);
    const entry = shelf.entries.find((candidate) => candidate.kind === 'unit')!;
    const initialPlan = app.generateTodayPlan();
    const oldTask = initialPlan.tasks.find(
      (task) => task.exerciseVersionId === unit.exerciseVersionId,
    )!;

    unitOfWork.run((working) => {
      addSession(working, 'session_replaced_active', unit.exerciseVersionId, 'in_progress');
    });
    const changedShelf = app.updateEntry(shelf.shelf.id, entry.id, {
      expectedVersion: shelf.shelf.version,
      exerciseVersionId: replacementVersionId,
    });
    const beforeRegeneration = app.getTodayPlan()!;
    expect(beforeRegeneration.tasks.find((task) => task.id === oldTask.id)).toMatchObject({
      status: 'in_progress',
      sessionId: 'session_replaced_active',
    });

    const regenerated = app.generateTodayPlan({
      regenerate: true,
      expectedVersion: beforeRegeneration.version,
    });
    expect(regenerated.tasks.find((task) => task.id === oldTask.id)).toMatchObject({
      status: 'in_progress',
      sessionId: 'session_replaced_active',
    });
    expect(regenerated.tasks.some((task) => task.exerciseVersionId === replacementVersionId)).toBe(
      true,
    );
    expect(
      changedShelf.entries.find((candidate) => candidate.id === entry.id)?.exerciseVersionId,
    ).toBe(replacementVersionId);
    unitOfWork.run((working) => {
      const session = working.sessions.find(
        (candidate) => candidate.id === 'session_replaced_active',
      )!;
      session.status = 'completed';
      session.completedAt = '2026-09-28T17:10:00.000Z';
    });
    expect(app.getTodayPlan()?.tasks.find((task) => task.id === oldTask.id)?.status).toBe(
      'completed',
    );
  });
});
