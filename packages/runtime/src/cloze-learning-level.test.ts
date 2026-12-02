import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFsrsScheduler,
  createLibraryLinguisticAnalyzer,
  ListeningApplication,
} from '@listening/domain';
import { DerivedNotReadyError } from '@listening/storage';
import { afterEach, expect, it } from 'vitest';
import type { Runtime } from './runtime.js';
import { createRuntime } from './runtime.js';
import { readClozeLearningLevel } from './cloze-learning-level.js';
import { drainDerivedDataForTest } from '../../../tests/helpers/derived-data.js';

const runtimes: Runtime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) {
    runtime.store.close();
    await rm(runtime.dir, { recursive: true, force: true });
  }
});

async function runtimeFixture(): Promise<Runtime> {
  const runtime = await createRuntime(await mkdtemp(join(tmpdir(), 'listening-cloze-level-')));
  runtimes.push(runtime);
  return runtime;
}

function createThreeBlankExercise(app: ListeningApplication, title: string) {
  const text = 'The birds admire cats and dogs.';
  const material = app.createMaterial({
    title,
    mediaId: `media-${title}`,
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
  const revision = app.publishRevision(material.revision!.id, material.revision!.version).revision!;
  const segment = material.segments[0]!;
  const blanks = ['birds', 'cats', 'dogs'].map((answer) => ({
    segmentId: segment.id,
    startOffset: text.indexOf(answer),
    endOffset: text.indexOf(answer) + answer.length,
    targetLemma: answer.slice(0, -1),
    partOfSpeechHint: 'noun' as const,
    metadataSource: 'user' as const,
  }));
  const draft = app.createExerciseDraft({
    materialId: material.material.id,
    materialRevisionId: revision.id,
    segmentIds: [segment.id],
    blanks,
  });
  const version = app.publishExerciseVersion(
    draft.exerciseVersion.id,
    draft.exerciseVersion.version,
  );
  const session = app.startSession(version.id);
  return {
    segment,
    blankIds: draft.blanks.map((blank) => blank.id),
    sessionId: session.session.id,
  };
}

function submitAnswers(
  app: ListeningApplication,
  exercise: ReturnType<typeof createThreeBlankExercise>,
  answersByBlank: Record<string, string>,
): void {
  app.submitAttempt({
    sessionId: exercise.sessionId,
    segmentId: exercise.segment.id,
    submissionId: `submit-${exercise.sessionId}`,
    answersByBlank,
  });
}

it('reads a learner-specific level, excludes review answers, and throws while statistics rebuilds', async () => {
  const runtime = await runtimeFixture();
  expect(() => readClozeLearningLevel(runtime, 'local')).toThrow(DerivedNotReadyError);
  drainDerivedDataForTest(runtime);

  const localExercise = createThreeBlankExercise(runtime.app, 'local level');
  submitAnswers(
    runtime.app,
    localExercise,
    Object.fromEntries(localExercise.blankIds.map((id) => [id, ''])),
  );
  const localLevel = readClozeLearningLevel(runtime, 'local');
  expect(localLevel.level).toBeCloseTo(0.22, 12);
  expect(localLevel).toMatchObject({
    step: 3,
    basis: { sessions: 1, blanks: 3 },
  });

  const reviewCard = runtime.store
    .readFullSnapshot()
    .reviewCards.find((card) => card.learnerId === 'local');
  if (!reviewCard) throw new Error('Expected a review card for the incorrect dictation');
  runtime.app.submitReviewAnswer({
    cardId: reviewCard.id,
    expectedCardVersion: reviewCard.version,
    submissionId: `review-${reviewCard.id}`,
    answer: '',
  });
  expect(readClozeLearningLevel(runtime, 'local')).toEqual(localLevel);

  runtime.store.runFullSnapshot((state) => {
    state.learners.push({
      id: 'other',
      timeZone: 'UTC',
      createdAt: '2026-11-02T00:00:00.000Z',
    });
  });
  drainDerivedDataForTest(runtime);
  let id = 0;
  const otherApp = new ListeningApplication({
    unitOfWork: runtime.store,
    clock: { now: () => '2026-11-02T01:00:00.000Z' },
    ids: { next: (kind) => `${kind}_other_${++id}` },
    scheduler: createFsrsScheduler(),
    linguistics: createLibraryLinguisticAnalyzer({ correct: () => false }),
    targetEvidenceSource: runtime.targetEvidenceSource,
    learnerId: 'other',
  });
  const otherExercise = createThreeBlankExercise(otherApp, 'other level');
  submitAnswers(
    otherApp,
    otherExercise,
    Object.fromEntries(
      otherExercise.blankIds.map((id, index) => [id, ['birds', 'cats', 'dogs'][index]!]),
    ),
  );
  const otherLevel = readClozeLearningLevel(runtime, 'other');
  expect(otherLevel.level).toBeCloseTo(0.336, 12);
  expect(otherLevel).toMatchObject({ step: 4, basis: { sessions: 1, blanks: 3 } });
  expect(readClozeLearningLevel(runtime, 'local')).toEqual(localLevel);

  runtime.store.transaction(() => {
    runtime.store.db
      .prepare(
        "UPDATE derived_meta SET state='rebuilding', processed=1, total=2 WHERE name='statistics'",
      )
      .run();
  });
  expect(() => readClozeLearningLevel(runtime, 'local')).toThrow(DerivedNotReadyError);
});
