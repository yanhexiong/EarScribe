import { readFileSync } from 'node:fs';
import type {
  AppState,
  Clock,
  IdGenerator,
  IdKind,
  ReviewRating,
  SchedulableReviewCardStatus,
  SchedulerPort,
  SchedulerReviewInput,
  SchedulerState,
} from '@listening/contracts';
import { createEmptyState } from '@listening/contracts';
import { countWords } from '@listening/contracts';
import {
  analyzeErrorForm,
  createFsrsScheduler,
  createLibraryLinguisticAnalyzer,
  DomainError,
  gradeAnswer,
  ListeningApplication,
  MemoryUnitOfWork,
} from '../src/index.js';
import type { LinguisticAnalyzerPort } from '../src/ports/linguistics.js';
import type { ErrorHistoryReadPort } from '../src/dictation-submission.js';
import { describe, expect, it } from 'vitest';

interface GradingFixture {
  grading: Array<{
    id: string;
    input: string;
    answer: string;
    acceptedVariants: string[];
    isCorrect: boolean;
  }>;
  analysis: Array<{
    id: string;
    context: string;
    targetStartOffset: number;
    expected: string;
    actual: string;
    partOfSpeechHint: 'noun' | 'verb' | 'unknown';
    expectedForms: string[];
  }>;
}

const fixture = JSON.parse(
  readFileSync(new URL('../../contracts/fixtures/grading-analysis.json', import.meta.url), 'utf8'),
) as GradingFixture;

class TestClock implements Clock {
  constructor(public value = '2026-09-28T00:00:00.000Z') {}
  now(): string {
    return this.value;
  }
  tick(milliseconds = 1000): void {
    this.value = new Date(Date.parse(this.value) + milliseconds).toISOString();
  }
}

class TestIds implements IdGenerator {
  private count = 0;
  next(kind: IdKind): string {
    this.count += 1;
    return `${kind}_${this.count}`;
  }
}

class TestScheduler implements SchedulerPort {
  create(input: { now: string }): SchedulerState {
    return { status: 'new', dueAt: input.now, data: { count: 0, status: 'new' } };
  }

  review(input: SchedulerReviewInput): SchedulerState {
    const nextCount = Number((input.current.data as { count?: number } | null)?.count ?? 0) + 1;
    return {
      status: 'review',
      dueAt: new Date(Date.parse(input.reviewedAt) + 24 * 60 * 60 * 1000).toISOString(),
      data: { count: nextCount, rating: input.rating, status: 'review' },
    };
  }

  statusFromData(data: SchedulerState['data']): SchedulableReviewCardStatus {
    const status = (data as { status?: unknown } | null)?.status;
    return status === 'learning' || status === 'review' || status === 'relearning' ? status : 'new';
  }
}

function testState(): AppState {
  return createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: '2026-09-28T00:00:00.000Z' });
}

function makeApp(
  input: {
    analyzer?: LinguisticAnalyzerPort;
    state?: AppState;
    scheduler?: SchedulerPort;
    errorHistory?: ErrorHistoryReadPort;
  } = {},
) {
  const clock = new TestClock();
  const unitOfWork = new MemoryUnitOfWork(input.state ?? testState());
  const app = new ListeningApplication({
    unitOfWork,
    clock,
    ids: new TestIds(),
    scheduler: input.scheduler ?? new TestScheduler(),
    linguistics: input.analyzer ?? createLibraryLinguisticAnalyzer(),
    ...(input.errorHistory ? { errorHistory: input.errorHistory } : {}),
    learnerId: 'local',
  });
  return { app, clock, unitOfWork };
}

const analyzer = createLibraryLinguisticAnalyzer();

it('can read weak-term errors without requiring related history groups', () => {
  let relatedGroupLookups = 0;
  const { app } = makeApp({
    errorHistory: {
      getGroups: () => [],
      getGroupsForKeys: () => {
        relatedGroupLookups += 1;
        throw new Error('正在整理历史记录（0%）');
      },
    },
  });
  const text = 'I have two dogs.';
  const startOffset = text.indexOf('dogs');
  const material = app.createMaterial({
    title: 'Cloze weak terms',
    mediaId: 'weak-term-media',
    durationMs: 4000,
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
  const draft = app.createExerciseDraft({
    materialId: material.material.id,
    materialRevisionId: material.revision!.id,
    segmentIds: [material.segments[0]!.id],
    blanks: [{ segmentId: material.segments[0]!.id, startOffset, endOffset: startOffset + 4 }],
  });
  const published = app.publishExerciseVersion(
    draft.exerciseVersion.id,
    draft.exerciseVersion.version,
  );
  const session = app.startSession(published.id);
  app.submitAttempt({
    sessionId: session.session.id,
    segmentId: material.segments[0]!.id,
    submissionId: 'weak-term-wrong-answer',
    answersByBlank: { [draft.blanks[0]!.id]: 'dog' },
  });

  expect(() => app.getErrors({ learnerId: 'local' })).toThrow('正在整理历史记录（0%）');
  expect(relatedGroupLookups).toBe(1);
  const errors = app.getErrors({ learnerId: 'local' }, { includeRelatedGroups: false });
  expect(errors).toHaveLength(1);
  expect(errors[0]?.learningItem.targetText).toBe('dogs');
  expect(errors[0]?.relatedGroups).toEqual([]);
  expect(relatedGroupLookups).toBe(1);
});

it('persists independent playback timing and rejects excessive overlap or media overflow', () => {
  const { app, unitOfWork } = makeApp();
  const text = 'Hello. World.';
  const segments = [
    {
      text: 'Hello.',
      textStartOffset: 0,
      textEndOffset: 6,
      timeStartMs: 0,
      timeEndMs: 1000,
      playbackStartMs: 0,
      playbackEndMs: 1120,
    },
    {
      text: 'World.',
      textStartOffset: 7,
      textEndOffset: 13,
      timeStartMs: 1000,
      timeEndMs: 1900,
      playbackStartMs: 920,
      playbackEndMs: 2000,
    },
  ];
  const material = app.createMaterial({
    title: 'Playback',
    durationMs: 2000,
    initialText: text,
    initialSegments: segments,
  });
  expect(material.segments.map((s) => [s.timeStartMs, s.playbackStartMs, s.playbackEndMs])).toEqual(
    [
      [0, 0, 1120],
      [1000, 920, 2000],
    ],
  );
  expect(() =>
    app.createRevision(material.material.id, {
      correctedText: text,
      transcriptKind: 'edited',
      segments: [segments[0]!, { ...segments[1]!, playbackStartMs: 800 }],
    }),
  ).toThrow(/250/);
  expect(() =>
    app.createRevision(material.material.id, {
      correctedText: text,
      transcriptKind: 'edited',
      segments: [segments[0]!, { ...segments[1]!, playbackEndMs: 2001 }],
    }),
  ).toThrow(/media/);
  const revision = app.createRevision(material.material.id, {
    correctedText: text,
    transcriptKind: 'edited',
    segments,
  });
  app.updateRevision(revision.id, revision.version, {
    correctedText: text,
    status: 'needs_review',
    segments: segments.map(({ playbackStartMs, playbackEndMs, ...s }) => s),
  });
  expect(
    unitOfWork
      .read()
      .segments.filter((s) => s.revisionId === revision.id)
      .every((s) => s.playbackStartMs == null),
  ).toBe(true);
});

it('keeps translation review pending only while a segment has no saved translation', () => {
  const { app, unitOfWork } = makeApp();
  const material = app.createMaterial({
    title: 'Translation review state',
    initialText: 'We listen.',
    initialSegments: [
      {
        text: 'We listen.',
        textStartOffset: 0,
        textEndOffset: 10,
        translation: '我们听。',
      },
    ],
  });
  const inherited = app.createRevision(material.material.id, {
    correctedText: 'We listen.',
    transcriptKind: 'edited',
    segments: [
      {
        text: 'We listen.',
        textStartOffset: 0,
        textEndOffset: 10,
        translationNeedsReview: true,
      },
    ],
  });
  const inheritedSegment = unitOfWork
    .read()
    .segments.find((segment) => segment.revisionId === inherited.id)!;
  expect(inheritedSegment.translationNeedsReview).toBeUndefined();
  expect(
    unitOfWork.read().translations?.some((item) => item.segmentId === inheritedSegment.id),
  ).toBe(true);

  const pending = app.createRevision(material.material.id, {
    correctedText: 'We learn.',
    transcriptKind: 'edited',
    segments: [
      {
        text: 'We learn.',
        textStartOffset: 0,
        textEndOffset: 9,
        translationNeedsReview: true,
      },
    ],
  });
  const pendingSegment = unitOfWork
    .read()
    .segments.find((segment) => segment.revisionId === pending.id)!;
  expect(pendingSegment.translationNeedsReview).toBe(true);

  const translated = app.createRevision(material.material.id, {
    correctedText: 'We rest.',
    transcriptKind: 'edited',
    segments: [
      {
        text: 'We rest.',
        textStartOffset: 0,
        textEndOffset: 8,
        translationNeedsReview: true,
        translation: '我们休息。',
      },
    ],
  });
  const translatedSegment = unitOfWork
    .read()
    .segments.find((segment) => segment.revisionId === translated.id)!;
  expect(translatedSegment.translationNeedsReview).toBeUndefined();
  expect(
    unitOfWork.read().translations?.some((item) => item.segmentId === translatedSegment.id),
  ).toBe(true);
});

it('preserves explicit translation review state across stable revision saves', () => {
  const { app, unitOfWork } = makeApp();
  const material = app.createMaterial({
    title: 'Stable translation review state',
    initialText: 'We listen.',
    initialSegments: [
      {
        text: 'We listen.',
        textStartOffset: 0,
        textEndOffset: 10,
        timeStartMs: 0,
        timeEndMs: 1000,
        translation: '我们听。',
      },
    ],
  });
  const revision = material.revision!;
  const segment = material.segments[0]!;
  const translation = unitOfWork.read().translations?.find((item) => item.segmentId === segment.id);

  const editedText = 'We listen carefully.';
  const confirmed = app.updateRevision(revision.id, revision.version, {
    correctedText: editedText,
    status: 'needs_review',
    segments: [
      {
        id: segment.id,
        text: editedText,
        textStartOffset: 0,
        textEndOffset: editedText.length,
        timeStartMs: 0,
        timeEndMs: 1000,
        translation: '我们听。',
        translationNeedsReview: false,
      },
    ],
  });
  const confirmedSegment = unitOfWork.read().segments.find((item) => item.id === segment.id)!;
  expect(confirmedSegment.translationNeedsReview).toBeUndefined();
  expect(unitOfWork.read().translations?.find((item) => item.segmentId === segment.id)).toEqual(
    translation,
  );

  const explicitlyPending = app.updateRevision(confirmed.id, confirmed.version, {
    correctedText: editedText,
    status: 'needs_review',
    segments: [
      {
        id: segment.id,
        text: editedText,
        textStartOffset: 0,
        textEndOffset: editedText.length,
        timeStartMs: 0,
        timeEndMs: 1100,
        translation: '我们听。',
        translationNeedsReview: true,
      },
    ],
  });
  expect(
    unitOfWork.read().segments.find((item) => item.id === segment.id)?.translationNeedsReview,
  ).toBe(true);

  app.updateRevision(explicitlyPending.id, explicitlyPending.version, {
    correctedText: editedText,
    status: 'needs_review',
    segments: [
      {
        id: segment.id,
        text: editedText,
        textStartOffset: 0,
        textEndOffset: editedText.length,
        timeStartMs: 0,
        timeEndMs: 1200,
      },
    ],
  });
  expect(
    unitOfWork.read().segments.find((item) => item.id === segment.id)?.translationNeedsReview,
  ).toBe(true);
});

describe('deterministic grading and reusable linguistic fixture', () => {
  it.each(fixture.grading)('$id', (testCase) => {
    expect(gradeAnswer(testCase.input, testCase.answer, testCase.acceptedVariants).isCorrect).toBe(
      testCase.isCorrect,
    );
  });

  it.each(fixture.analysis)('$id', (testCase) => {
    const end = testCase.targetStartOffset + testCase.expected.length;
    const segment = {
      id: testCase.id,
      revisionId: 'revision',
      ordinal: 0,
      text: testCase.context,
      textStartOffset: 0,
      textEndOffset: testCase.context.length,
      timeStartMs: 0,
      timeEndMs: 1000,
      alignmentStatus: 'aligned' as const,
      excludedFromExercises: false,
      createdAt: '2026-09-28T00:00:00.000Z',
    };
    const blank = {
      id: `blank_${testCase.id}`,
      exerciseVersionId: 'exercise_version',
      segmentId: segment.id,
      startOffset: testCase.targetStartOffset,
      endOffset: end,
      answer: testCase.expected,
      acceptedAnswers: [],
      targetLemma: null,
      partOfSpeechHint: testCase.partOfSpeechHint,
      metadataSource: testCase.partOfSpeechHint === 'unknown' ? null : ('user' as const),
    };
    const result = analyzeErrorForm(
      {
        expectedAnswer: testCase.expected,
        actualAnswer: testCase.actual,
        responseState: 'answered',
        blank,
        segment,
      },
      analyzer,
    );
    expect(result.formLabels.map((label) => label.tag).sort()).toEqual(
      [...testCase.expectedForms].sort(),
    );
  });

  it('keeps blank/skipped causes unknown and does not infer a learning reason', () => {
    const segment = {
      id: 'segment',
      revisionId: 'revision',
      ordinal: 0,
      text: 'A lantern glows.',
      textStartOffset: 0,
      textEndOffset: 16,
      timeStartMs: 0,
      timeEndMs: 1000,
      alignmentStatus: 'aligned' as const,
      excludedFromExercises: false,
      createdAt: '2026-09-28T00:00:00.000Z',
    };
    const blank = {
      id: 'blank',
      exerciseVersionId: 'exercise',
      segmentId: segment.id,
      startOffset: 2,
      endOffset: 9,
      answer: 'lantern',
      acceptedAnswers: [],
      targetLemma: null,
      partOfSpeechHint: 'unknown' as const,
      metadataSource: null,
    };
    const result = analyzeErrorForm(
      { expectedAnswer: 'lantern', actualAnswer: '', responseState: 'empty', blank, segment },
      analyzer,
    );
    expect(result.formLabels.map((label) => label.tag)).toEqual(['unanswered']);
    expect(result.formLabels[0].status).toBe('confirmed');
  });
});

describe('stack-neutral application behavior', () => {
  it('preserves explicitly cleared audio timing through revision creation and edits', () => {
    const { app, unitOfWork } = makeApp();
    const text = 'First sentence. Second sentence.';
    const secondStart = text.indexOf('Second');
    const segments = [
      {
        text: text.slice(0, secondStart),
        textStartOffset: 0,
        textEndOffset: secondStart,
        timeStartMs: 0,
        timeEndMs: 1200,
        alignmentStatus: 'manual' as const,
      },
      {
        text: text.slice(secondStart),
        textStartOffset: secondStart,
        textEndOffset: text.length,
        timeStartMs: null,
        timeEndMs: null,
        timingCleared: true,
        alignmentStatus: 'needs_review' as const,
      },
    ];
    const material = app.createMaterial({
      title: 'Timing',
      initialText: text,
      initialSegments: segments,
    });

    expect(material.segments.map((segment) => segment.timingCleared)).toEqual([false, true]);
    const revision = app.createRevision(material.material.id, {
      correctedText: text,
      transcriptKind: 'edited',
      segments,
    });
    const revisionSegments = () =>
      unitOfWork.read().segments.filter((segment) => segment.revisionId === revision.id);
    expect(revisionSegments().map((segment) => segment.timingCleared)).toEqual([false, true]);
    expect(revisionSegments()[1]).toMatchObject({ timeStartMs: null, timeEndMs: null });

    app.updateRevision(revision.id, revision.version, {
      correctedText: text,
      status: 'needs_review',
      segments,
    });
    expect(revisionSegments().map((segment) => segment.timingCleared)).toEqual([false, true]);
    expect(() =>
      app.createRevision(material.material.id, {
        correctedText: text,
        transcriptKind: 'edited',
        segments: [{ ...segments[0]!, timingCleared: true }, segments[1]!],
      }),
    ).toThrow('A deliberately cleared segment cannot have an audio time range');
  });

  it('discards only unpublished exercise drafts while retaining their source and blanks', () => {
    const { app, unitOfWork } = makeApp();
    const text = 'These are examples.';
    const material = app.createMaterial({
      title: 'Examples',
      mediaId: 'fixture-audio',
      durationMs: 2000,
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 0,
          timeEndMs: 2000,
          alignmentStatus: 'manual',
        },
      ],
    });
    const segment = material.segments[0]!;
    const makeDraft = (status: 'draft' | 'needs_review' = 'draft') =>
      app.createExerciseDraft({
        materialId: material.material.id,
        materialRevisionId: material.revision!.id,
        title: 'Examples cloze',
        segmentIds: [segment.id],
        blanks: [
          {
            segmentId: segment.id,
            startOffset: text.indexOf('examples'),
            endOffset: text.indexOf('examples') + 'examples'.length,
          },
        ],
        status,
      });

    const draft = makeDraft();
    const originalBlanks = unitOfWork
      .read()
      .blanks.filter((blank) => blank.exerciseVersionId === draft.exerciseVersion.id);
    const discarded = app.discardExerciseDraft(draft.exerciseVersion.id, 1);

    expect(discarded).toMatchObject({
      id: draft.exerciseVersion.id,
      status: 'archived',
      version: 2,
      materialRevisionId: material.revision!.id,
      segmentIds: [segment.id],
      blankIds: draft.blanks.map((blank) => blank.id),
      publishedAt: null,
    });
    expect(
      unitOfWork.read().blanks.filter((blank) => blank.exerciseVersionId === discarded.id),
    ).toEqual(originalBlanks);
    expect(() => app.discardExerciseDraft(discarded.id, 1)).toThrow(DomainError);

    const needsReview = makeDraft('needs_review');
    expect(app.discardExerciseDraft(needsReview.exerciseVersion.id, 1).status).toBe('archived');

    const publishedDraft = makeDraft();
    const published = app.publishExerciseVersion(
      publishedDraft.exerciseVersion.id,
      publishedDraft.exerciseVersion.version,
    );
    expect(() => app.discardExerciseDraft(published.id, published.version)).toThrow(
      'Only unpublished exercise drafts can be discarded',
    );
  });

  it('soft-deletes a material without changing completed scores or error history', () => {
    const { app, unitOfWork } = makeApp();
    const text = 'I have two dogs.';
    const startOffset = text.indexOf('dogs');
    const material = app.createMaterial({
      title: 'Dogs',
      mediaId: 'shared-media',
      durationMs: 2000,
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 0,
          timeEndMs: 2000,
          alignmentStatus: 'manual',
        },
      ],
    });
    const exercise = app.createExerciseDraft({
      materialId: material.material.id,
      materialRevisionId: material.revision!.id,
      title: 'Plural practice',
      segmentIds: material.segments.map((segment) => segment.id),
      blanks: [{ segmentId: material.segments[0]!.id, startOffset, endOffset: startOffset + 4 }],
    });
    const published = app.publishExerciseVersion(
      exercise.exerciseVersion.id,
      exercise.exerciseVersion.version,
    );
    const completedSession = app.startSession(published.id);
    const attempt = app.submitAttempt({
      sessionId: completedSession.session.id,
      segmentId: material.segments[0]!.id,
      submissionId: 'delete-material-wrong-answer',
      answersByBlank: { [exercise.blanks[0]!.id]: 'dog' },
    }).attempt;
    const correction = app.correctAttempt({
      attemptId: attempt.id,
      submissionId: 'delete-material-correction',
      answersByBlank: { [exercise.blanks[0]!.id]: 'dogs' },
    });
    const activeSession = app.startSession(published.id);
    const before = unitOfWork.read();
    const beforeStats = app.getStats({ learnerId: 'local' });

    expect(app.previewMaterialDeletion(material.material.id)).toMatchObject({
      title: 'Dogs',
      alreadyDeleted: false,
      exerciseCount: 1,
      exerciseVersionCount: 1,
      activeSessionCount: 1,
      completedSessionCount: 1,
      submittedAttemptCount: 1,
      wrongBlankCount: 1,
      errorObservationCount: 1,
      mediaId: 'shared-media',
    });

    const deleted = app.deleteMaterial(material.material.id);
    expect(deleted).toMatchObject({ alreadyDeleted: false, materialId: material.material.id });
    expect(app.deleteMaterial(material.material.id)).toMatchObject({
      alreadyDeleted: true,
      archivedAt: deleted.archivedAt,
    });
    expect(() => app.getMaterialDetail(material.material.id)).toThrowError(DomainError);
    expect(() => app.startSession(published.id)).toThrowError(DomainError);
    expect(() =>
      app.submitAttempt({
        sessionId: activeSession.session.id,
        segmentId: material.segments[0]!.id,
        submissionId: 'delete-material-late-answer',
        answersByBlank: { [exercise.blanks[0]!.id]: 'dogs' },
      }),
    ).toThrowError(expect.objectContaining({ code: 'invalid_transition' }));

    const after = unitOfWork.read();
    expect(after.attempts).toEqual(before.attempts);
    expect(after.attemptCorrections).toEqual(before.attemptCorrections);
    expect(after.errorObservations).toEqual(before.errorObservations);
    expect(
      after.sessions.find((session) => session.id === completedSession.session.id)?.status,
    ).toBe('completed');
    expect(after.sessions.find((session) => session.id === activeSession.session.id)?.status).toBe(
      'abandoned',
    );
    expect(after.reviewCards.every((card) => card.status === 'archived')).toBe(true);
    const afterStats = app.getStats({ learnerId: 'local' });
    expect(afterStats.submittedBlankCount).toBe(beforeStats.submittedBlankCount);
    expect(afterStats.wrongBlankCount).toBe(beforeStats.wrongBlankCount);
    expect(after.attemptCorrections.some((item) => item.id === correction.id)).toBe(true);
  });

  it('exposes only the hidden phrase word count and keeps it as one graded blank', () => {
    expect(countWords("don't look forward to the U.S. office, e.g. today")).toBe(9);
    expect(countWords('one,   two...')).toBe(2);

    const { app } = makeApp();
    const text = 'We look forward to summer.';
    const startOffset = text.indexOf('look');
    const endOffset = startOffset + 'look forward to'.length;
    const detail = app.createMaterial({
      title: 'Phrases',
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 0,
          timeEndMs: 1800,
          alignmentStatus: 'aligned',
        },
      ],
    });
    const media = app.attachMaterialMedia(detail.material.id, {
      mediaId: 'media_phrases',
      durationMs: 1800,
    });
    const exercise = app.createExerciseDraft({
      materialId: media.id,
      materialRevisionId: detail.revision!.id,
      title: 'Phrase blank',
      mode: 'manual',
      segmentIds: detail.segments.map((segment) => segment.id),
      blanks: [{ segmentId: detail.segments[0]!.id, startOffset, endOffset }],
    });
    const published = app.publishExerciseVersion(
      exercise.exerciseVersion.id,
      exercise.exerciseVersion.version,
    );
    const session = app.startSession(published.id);

    expect(session.blanks).toEqual([
      { id: exercise.blanks[0]!.id, segmentId: detail.segments[0]!.id, wordCount: 3 },
    ]);
    expect(JSON.stringify(session)).not.toContain('look forward to');
    expect(session.segments[0]?.clozeText).toBe(`We {{blank:${exercise.blanks[0]!.id}}} summer.`);

    const result = app.submitAttempt({
      sessionId: session.session.id,
      segmentId: detail.segments[0]!.id,
      submissionId: 'phrase-blank-submit',
      answersByBlank: { [exercise.blanks[0]!.id]: 'look to' },
    });
    expect(result.attempt.wrongBlankCount).toBe(1);
    expect(result.observations).toHaveLength(1);
    expect(app.getDueReviews()[0]?.targetBlank).toEqual({
      id: exercise.blanks[0]!.id,
      segmentId: detail.segments[0]!.id,
      wordCount: 3,
    });
  });

  it('publishes versioned materials, redacts practice answers, counts one error per blank, and links later success', () => {
    const { app, clock, unitOfWork } = makeApp();
    const text = 'These dogs bark.\nThose dogs play.';
    const firstEnd = text.indexOf('\n');
    const detail = app.createMaterial({
      title: 'Dogs',
      initialText: text,
      initialSegments: [
        {
          text: text.slice(0, firstEnd),
          textStartOffset: 0,
          textEndOffset: firstEnd,
          timeStartMs: 0,
          timeEndMs: 1400,
          alignmentStatus: 'aligned',
        },
        {
          text: text.slice(firstEnd + 1),
          textStartOffset: firstEnd + 1,
          textEndOffset: text.length,
          timeStartMs: 1400,
          timeEndMs: 3000,
          alignmentStatus: 'aligned',
        },
      ],
    });
    expect(detail.revision?.status).toBe('draft');
    const material = app.attachMaterialMedia(detail.material.id, {
      mediaId: 'media_dogs',
      durationMs: 3000,
    });
    expect(material.mediaId).toBe('media_dogs');
    expect(() =>
      app.attachMaterialMedia(material.id, { mediaId: 'replacement', durationMs: 3000 }),
    ).toThrowError(DomainError);
    const segments = detail.segments;
    const exercise = app.createExerciseDraft({
      materialId: material.id,
      materialRevisionId: detail.revision!.id,
      title: 'Plural practice',
      mode: 'manual',
      segmentIds: segments.map((segment) => segment.id),
      blanks: segments.map((segment) => ({
        segmentId: segment.id,
        startOffset: 6,
        endOffset: 10,
        targetLemma: 'dog',
        partOfSpeechHint: 'noun',
        metadataSource: 'user',
      })),
    });
    const published = app.publishExerciseVersion(
      exercise.exerciseVersion.id,
      exercise.exerciseVersion.version,
    );
    expect(published.status).toBe('ready');
    expect(app.getMaterialDetail(material.id).revision?.status).toBe('ready');

    const session = app.startSession(published.id);
    expect(session.segments[0].clozeText).toBe(`These {{blank:${exercise.blanks[0].id}}} bark.`);
    const preSubmitJson = JSON.stringify(session);
    expect(preSubmitJson).not.toContain('dogs');
    expect(session.blanks[0]).toEqual({
      id: exercise.blanks[0].id,
      segmentId: segments[0].id,
      wordCount: 1,
    });

    const firstResult = app.submitAttempt({
      sessionId: session.session.id,
      segmentId: segments[0].id,
      submissionId: 'submit-first',
      answersByBlank: { [exercise.blanks[0].id]: 'dog' },
    });
    expect(firstResult.attempt.wrongBlankCount).toBe(1);
    expect(firstResult.observations).toHaveLength(1);
    expect(firstResult.observations[0].responseState).toBe('answered');
    expect(unitOfWork.read().errorAnalyses[0].causeLabels).toEqual([]);
    expect(unitOfWork.read().reviewCards).toHaveLength(1);

    const replay = app.submitAttempt({
      sessionId: session.session.id,
      segmentId: segments[0].id,
      submissionId: 'submit-first',
      answersByBlank: { [exercise.blanks[0].id]: 'dog' },
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(unitOfWork.read().attempts).toHaveLength(1);
    expect(unitOfWork.read().errorObservations).toHaveLength(1);
    expect(() =>
      app.submitAttempt({
        sessionId: session.session.id,
        segmentId: segments[0].id,
        submissionId: 'submit-first',
        answersByBlank: { [exercise.blanks[0].id]: 'dogs' },
      }),
    ).toThrowError(expect.objectContaining({ code: 'idempotency_conflict' }));

    const analysis = app.confirmErrorAnalysis({
      observationId: firstResult.observations[0].id,
      expectedVersion: 1,
      causeLabels: [
        {
          tag: 'known_but_unheard',
          source: 'model',
          status: 'suggested',
          confidence: 0.2,
          evidence: ['old evidence'],
        },
      ],
    });
    expect(analysis.causeLabels).toEqual([
      {
        tag: 'known_but_unheard',
        source: 'user',
        status: 'confirmed',
        confidence: null,
        evidence: [],
      },
    ]);
    expect(() =>
      app.confirmErrorAnalysis({
        observationId: firstResult.observations[0].id,
        expectedVersion: 1,
        causeLabels: [],
      }),
    ).toThrowError(expect.objectContaining({ code: 'conflict' }));

    clock.tick();
    const secondResult = app.submitAttempt({
      sessionId: session.session.id,
      segmentId: segments[1].id,
      submissionId: 'submit-second',
      answersByBlank: { [exercise.blanks[1].id]: 'dogs' },
    });
    expect(secondResult.attempt.correctBlankCount).toBe(1);
    expect(secondResult.attempt.wrongBlankCount).toBe(0);
    expect(app.getSessionDetail(session.session.id).session.status).toBe('completed');

    const lexicalGroup = app.getErrorGroups({
      learnerId: 'local',
      kind: 'lexical_item',
      key: 'dog',
    })[0];
    expect(lexicalGroup.occurrenceCount).toBe(1);
    expect(lexicalGroup.independentSuccessAttemptIds).toEqual([secondResult.attempt.id]);
    expect(lexicalGroup.distinctContextCount).toBe(1);

    app.correctAttempt({
      attemptId: firstResult.attempt.id,
      submissionId: 'correction-first',
      answersByBlank: { [exercise.blanks[0].id]: 'dogs' },
    });
    const correctedGroup = app.getErrorGroups({
      learnerId: 'local',
      kind: 'lexical_item',
      key: 'dog',
    })[0];
    expect(correctedGroup.correctionIds).toHaveLength(1);
    expect(correctedGroup.occurrenceCount).toBe(1);
    expect(correctedGroup.independentSuccessAttemptIds).toEqual([secondResult.attempt.id]);

    const stats = app.getStats({ learnerId: 'local' });
    expect(stats).toMatchObject({
      submittedBlankCount: 2,
      wrongBlankCount: 1,
      correctBlankCount: 1,
      unansweredBlankCount: 0,
      distinctErrorObservationCount: 1,
    });
    expect(stats.errorFormCounts.noun_plural_omission).toBe(1);
    expect(stats.errorFormOpportunityCounts.noun_plural_omission).toBe(2);
    expect(stats.causeCounts.known_but_unheard).toBe(1);
  });

  it('stores review answers before grading and advances FSRS once with version checks', () => {
    const { app, clock, unitOfWork } = makeApp();
    const text = 'She walks daily.';
    const detail = app.createMaterial({
      title: 'Walks',
      mediaId: 'media_walks',
      durationMs: 2000,
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 0,
          timeEndMs: 2000,
          alignmentStatus: 'aligned',
        },
      ],
    });
    const exercise = app.createExerciseDraft({
      materialId: detail.material.id,
      materialRevisionId: detail.revision!.id,
      segmentIds: [detail.segments[0].id],
      blanks: [
        {
          segmentId: detail.segments[0].id,
          startOffset: 4,
          endOffset: 9,
          partOfSpeechHint: 'verb',
          metadataSource: 'user',
        },
      ],
    });
    const published = app.publishExerciseVersion(
      exercise.exerciseVersion.id,
      exercise.exerciseVersion.version,
    );
    const session = app.startSession(published.id);
    const first = app.submitAttempt({
      sessionId: session.session.id,
      segmentId: detail.segments[0].id,
      submissionId: 'wrong',
      answersByBlank: { [exercise.blanks[0].id]: '' },
    });
    const card = unitOfWork.read().reviewCards[0];
    expect(card.status).toBe('new');
    const beforeAnswer = app.getDueReviews();
    expect(beforeAnswer).toHaveLength(1);
    expect(beforeAnswer[0]?.pendingReview).toBeUndefined();
    expect(JSON.stringify(beforeAnswer)).not.toContain('walks');
    const review = app.submitReviewAnswer({
      cardId: card.id,
      expectedCardVersion: card.version,
      submissionId: 'review-answer',
      answer: '',
      skipped: true,
    });
    expect(review.reviewAttempt.skipped).toBe(true);
    expect(review.observation?.responseState).toBe('skipped');
    expect(review.observation?.source).toBe('review');
    const afterAnswer = app.getDueReviews();
    expect(afterAnswer[0]?.pendingReview).toEqual({
      attempt: review.reviewAttempt,
      expectedAnswer: 'walks',
    });
    expect(JSON.stringify(afterAnswer)).toContain('walks');
    expect(() =>
      app.submitReviewAnswer({
        cardId: card.id,
        expectedCardVersion: card.version,
        submissionId: 'review-answer-again',
        answer: 'walks',
      }),
    ).toThrowError(expect.objectContaining({ code: 'already_submitted' }));

    const event = app.gradeReview({
      reviewAttemptId: review.reviewAttempt.id,
      expectedCardVersion: card.version,
      submissionId: 'review-grade',
      rating: 'again',
    });
    expect(event.rating).toBe('again');
    expect(event.scheduledCard.version).toBe(card.version + 1);
    expect(
      app.gradeReview({
        reviewAttemptId: review.reviewAttempt.id,
        expectedCardVersion: card.version,
        submissionId: 'review-grade',
        rating: 'again',
      }).id,
    ).toBe(event.id);
    expect(app.getDueReviews()).toHaveLength(0);
    expect(() =>
      app.gradeReview({
        reviewAttemptId: review.reviewAttempt.id,
        expectedCardVersion: card.version,
        submissionId: 'stale-grade',
        rating: 'good',
      }),
    ).toThrowError(expect.objectContaining({ code: 'conflict' }));
    expect(first.observations).toHaveLength(1);
    clock.tick();
  });

  it('suspends and resumes a review card without changing its scheduled state or payload', () => {
    const { app, unitOfWork } = makeApp();
    const text = 'She walks daily.';
    const material = app.createMaterial({
      title: 'Pause review',
      mediaId: 'media_pause_review',
      durationMs: 2000,
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 0,
          timeEndMs: 2000,
          alignmentStatus: 'aligned',
        },
      ],
    });
    const exercise = app.createExerciseDraft({
      materialId: material.material.id,
      materialRevisionId: material.revision!.id,
      segmentIds: [material.segments[0].id],
      blanks: [
        {
          segmentId: material.segments[0].id,
          startOffset: 4,
          endOffset: 9,
        },
      ],
    });
    const published = app.publishExerciseVersion(
      exercise.exerciseVersion.id,
      exercise.exerciseVersion.version,
    );
    const session = app.startSession(published.id);
    const sourceAttempt = app.submitAttempt({
      sessionId: session.session.id,
      segmentId: material.segments[0].id,
      submissionId: 'pause-review-source',
      answersByBlank: { [exercise.blanks[0].id]: '' },
    });

    const item = unitOfWork.read().learningItems[0];
    const card = unitOfWork.read().reviewCards[0];
    const originalDueAt = card.dueAt;
    const originalSchedulerData = structuredClone(card.schedulerData);
    const paused = app.setLearningItemPaused({
      learningItemId: item.id,
      paused: true,
      expectedVersion: item.version,
    });
    let currentCard = unitOfWork.read().reviewCards[0];
    expect(paused).toMatchObject({ paused: true, version: item.version + 1 });
    expect(currentCard).toMatchObject({
      status: 'suspended',
      suspensionReason: 'learning_item_paused',
      suspendedFromStatus: 'new',
    });
    expect(currentCard.dueAt).toBe(originalDueAt);
    expect(currentCard.schedulerData).toEqual(originalSchedulerData);
    expect(app.getDueReviews()).toHaveLength(0);

    unitOfWork.run((state) => {
      const legacyCard = state.reviewCards[0] as unknown as Record<string, unknown>;
      delete legacyCard.suspensionReason;
      delete legacyCard.suspendedFromStatus;
    });

    const resumed = app.setLearningItemPaused({
      learningItemId: item.id,
      paused: false,
      expectedVersion: paused.version,
    });
    currentCard = unitOfWork.read().reviewCards[0];
    expect(resumed.paused).toBe(false);
    expect(currentCard).toMatchObject({
      status: 'new',
      suspensionReason: null,
      suspendedFromStatus: null,
    });
    expect(currentCard.dueAt).toBe(originalDueAt);
    expect(currentCard.schedulerData).toEqual(originalSchedulerData);
    expect(app.getDueReviews()).toHaveLength(1);

    const review = app.submitReviewAnswer({
      cardId: currentCard.id,
      expectedCardVersion: currentCard.version,
      submissionId: 'pause-review-answer',
      answer: 'walks',
    });
    const event = app.gradeReview({
      reviewAttemptId: review.reviewAttempt.id,
      expectedCardVersion: currentCard.version,
      submissionId: 'pause-review-grade',
      rating: 'good',
    });
    expect(event.scheduledCard.status).toBe('review');

    const reviewedDueAt = event.scheduledCard.dueAt;
    const reviewedSchedulerData = structuredClone(event.scheduledCard.schedulerData);
    const pausedAgain = app.setLearningItemPaused({
      learningItemId: item.id,
      paused: true,
      expectedVersion: resumed.version,
    });
    currentCard = unitOfWork.read().reviewCards[0];
    expect(currentCard).toMatchObject({
      status: 'suspended',
      suspensionReason: 'learning_item_paused',
      suspendedFromStatus: 'review',
    });
    expect(currentCard.dueAt).toBe(reviewedDueAt);
    expect(currentCard.schedulerData).toEqual(reviewedSchedulerData);

    const resumedAgain = app.setLearningItemPaused({
      learningItemId: item.id,
      paused: false,
      expectedVersion: pausedAgain.version,
    });
    currentCard = unitOfWork.read().reviewCards[0];
    expect(currentCard).toMatchObject({
      status: 'review',
      suspensionReason: null,
      suspendedFromStatus: null,
    });
    expect(currentCard.dueAt).toBe(reviewedDueAt);
    expect(currentCard.schedulerData).toEqual(reviewedSchedulerData);
    expect(
      app.setLearningItemPaused({
        learningItemId: item.id,
        paused: false,
        expectedVersion: resumedAgain.version,
      }).version,
    ).toBe(resumedAgain.version);
    expect(() =>
      app.setLearningItemPaused({
        learningItemId: item.id,
        paused: false,
        expectedVersion: resumed.version,
      }),
    ).toThrowError(expect.objectContaining({ code: 'conflict' }));

    app.invalidateAttempt({ attemptId: sourceAttempt.attempt.id, reason: 'test invalidation' });
    expect(unitOfWork.read().reviewCards[0]).toMatchObject({
      status: 'suspended',
      suspensionReason: 'invalidated',
    });
    app.setLearningItemPaused({
      learningItemId: item.id,
      paused: false,
      expectedVersion: resumedAgain.version,
    });
    expect(unitOfWork.read().reviewCards[0]).toMatchObject({
      status: 'suspended',
      suspensionReason: 'invalidated',
    });
  });

  it('adapts ts-fsrs state through JSON and schedules a real review transition', () => {
    const scheduler = createFsrsScheduler();
    const created = scheduler.create({ now: '2026-09-28T00:00:00.000Z' });
    expect(created.status).toBe('new');
    expect(created.dueAt).toBe('2026-09-28T00:00:00.000Z');
    const next = scheduler.review({
      current: created,
      rating: 'good' as ReviewRating,
      reviewedAt: '2026-09-28T00:00:00.000Z',
    });
    expect(Date.parse(next.dueAt)).toBeGreaterThan(Date.parse('2026-09-28T00:00:00.000Z'));
    expect(next.data).toMatchObject({ adapter: 'ts-fsrs@5.4.2', schemaVersion: 1 });
    expect(() =>
      scheduler.review({
        current: { ...created, data: { bad: true } },
        rating: 'good',
        reviewedAt: '2026-09-28T00:00:00.000Z',
      }),
    ).toThrowError(DomainError);
  });

  it('rolls back all working changes when a transaction callback throws', () => {
    const uow = new MemoryUnitOfWork(testState());
    expect(() =>
      uow.run((state) => {
        state.stateVersion = 99;
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(uow.read().stateVersion).toBe(0);
  });
});
