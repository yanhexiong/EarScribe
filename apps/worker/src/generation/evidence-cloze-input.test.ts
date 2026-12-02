import { afterEach, describe, expect, it } from 'vitest';
import { createEmptyState, type AppState, type Segment } from '@listening/contracts';
import { SqliteStore } from '@listening/storage';
import type { AudioTextAlignmentResult } from '@listening/materials';
import type { Runtime } from '@listening/runtime';
import { readEvidenceClozeInput } from './evidence-cloze-input.js';

const now = '2026-10-30T12:00:00.000Z';
const segments: Segment[] = [
  {
    id: 'segment-one',
    revisionId: 'revision-one',
    ordinal: 0,
    text: 'Dogs run.',
    textStartOffset: 0,
    textEndOffset: 9,
    timeStartMs: 0,
    timeEndMs: 900,
    alignmentStatus: 'aligned',
    excludedFromExercises: false,
    createdAt: now,
  },
  {
    id: 'segment-two',
    revisionId: 'revision-one',
    ordinal: 1,
    text: 'Cats jump.',
    textStartOffset: 10,
    textEndOffset: 20,
    timeStartMs: 1000,
    timeEndMs: 2000,
    alignmentStatus: 'needs_review',
    excludedFromExercises: false,
    createdAt: now,
  },
  {
    id: 'segment-three',
    revisionId: 'revision-one',
    ordinal: 2,
    text: 'Kind of.',
    textStartOffset: 21,
    textEndOffset: 29,
    timeStartMs: 2100,
    timeEndMs: 2900,
    alignmentStatus: 'needs_review',
    excludedFromExercises: false,
    createdAt: now,
  },
];

describe('readEvidenceClozeInput', () => {
  let store: SqliteStore<AppState> | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });

  it('uses current cue words, excludes expired cues, and aggregates exact attempt and review history', () => {
    store = new SqliteStore(':memory:', () =>
      createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now }),
    );
    store.put('alignments', 'revision-one', alignment());
    store.runFullSnapshot((state) => {
      state.attempts.push(
        {
          id: 'attempt-dogs-wrong',
          learnerId: 'local',
          sessionId: 'session-one',
          exerciseVersionId: 'version-one',
          segmentId: 'segment-one',
          submissionId: 'submission-one',
          answersByBlank: { 'blank-one': 'dog' },
          skippedBlankIds: [],
          outcomes: [
            {
              blankId: 'blank-one',
              answer: 'dog',
              state: 'answered',
              expectedAnswer: 'Dogs',
              isCorrect: false,
            },
          ],
          submittedBlankCount: 1,
          correctBlankCount: 0,
          wrongBlankCount: 1,
          submittedAt: '2026-10-29T10:00:00.000Z',
        },
        {
          id: 'attempt-kind-of',
          learnerId: 'local',
          sessionId: 'session-one',
          exerciseVersionId: 'version-one',
          segmentId: 'segment-one',
          submissionId: 'submission-two',
          answersByBlank: { 'blank-two': 'kind of' },
          skippedBlankIds: [],
          outcomes: [
            {
              blankId: 'blank-two',
              answer: 'kind of',
              state: 'answered',
              expectedAnswer: 'Kind of',
              isCorrect: true,
            },
          ],
          submittedBlankCount: 1,
          correctBlankCount: 1,
          wrongBlankCount: 0,
          submittedAt: '2026-10-29T11:00:00.000Z',
        },
      );
      state.learningItems.push({
        id: 'item-dogs',
        learnerId: 'local',
        version: 1,
        contextKey: 'material:segment:0:4',
        exerciseVersionId: 'version-one',
        segmentId: 'segment-one',
        blankId: 'blank-one',
        targetText: 'Dogs',
        lexicalKey: 'dog',
        favorite: false,
        paused: false,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      });
      state.reviewCards.push({
        id: 'card-dogs',
        learnerId: 'local',
        learningItemId: 'item-dogs',
        status: 'review',
        suspensionReason: null,
        suspendedFromStatus: null,
        version: 1,
        dueAt: now,
        schedulerData: {},
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      });
      state.reviewAttempts.push({
        id: 'review-dogs-correct',
        learnerId: 'local',
        cardId: 'card-dogs',
        cardVersion: 1,
        submissionId: 'review-submission-one',
        answer: 'Dogs',
        skipped: false,
        isCorrect: true,
        suggestedRating: 'good',
        observedAt: '2026-10-30T10:00:00.000Z',
      });
    });

    const runtime: Pick<Runtime, 'store'> = { store };
    const sources = readEvidenceClozeInput({
      runtime,
      learnerId: 'local',
      revisionId: 'revision-one',
      segments,
      options: { targetHiddenWordRatio: 0.5 },
      now,
    });

    expect(sources.text).toBe('Dogs run.\nCats jump.\nKind of.');
    expect(sources.alignmentValid).toBe(true);
    expect(sources.alignedWords?.map((word) => word.text)).toEqual(['Dogs', 'run']);
    expect(sources.history?.dogs).toEqual({
      correctCount: 1,
      incorrectCount: 1,
      daysSinceLastAttempt: 1 / 12,
    });
    expect(sources.history?.['kind of']).toMatchObject({ correctCount: 1, incorrectCount: 0 });
    expect(sources.history).not.toHaveProperty('kind');
    expect(sources.history).not.toHaveProperty('of');
    expect(sources.history).not.toHaveProperty('cats');
  });

  it('keeps audio features absent when there is no usable alignment cue', () => {
    store = new SqliteStore(':memory:', () =>
      createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now }),
    );
    store.put('alignments', 'revision-one', {
      ...alignment(),
      segments: [],
      words: [],
      expiredCues: [],
    });
    const sources = readEvidenceClozeInput({
      runtime: { store },
      learnerId: 'local',
      revisionId: 'revision-one',
      segments,
      options: { targetHiddenWordRatio: 0.5 },
      now,
    });

    expect(sources.alignmentValid).toBe(false);
    expect(sources.alignedWords).toBeUndefined();
  });

  it('passes time-valid needs-review word evidence into the selector', () => {
    store = new SqliteStore(':memory:', () =>
      createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now }),
    );
    const current = alignment();
    store.put('alignments', 'revision-one', {
      ...current,
      segments: current.segments.map((cue) =>
        cue.segmentId === 'segment-one' ? { ...cue, status: 'needs_review' as const } : cue,
      ),
      words: current.words.map((word) =>
        word.sourceStartOffset < 9 ? { ...word, status: 'needs_review' as const } : word,
      ),
    });

    const sources = readEvidenceClozeInput({
      runtime: { store },
      learnerId: 'local',
      revisionId: 'revision-one',
      segments: [segments[0]!],
      options: { targetHiddenWordRatio: 0.5 },
      now,
    });

    expect(sources.alignmentValid).toBe(true);
    expect(sources.alignedWords?.map((word) => [word.text, word.status])).toEqual([
      ['Dogs', 'needs_review'],
      ['run', 'needs_review'],
    ]);
  });

  it('rejects old cue timing after a stable segment has moved to a non-overlapping range', () => {
    store = new SqliteStore(':memory:', () =>
      createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now }),
    );
    store.put('alignments', 'revision-one', alignment());
    const movedSegment = {
      ...segments[0]!,
      timeStartMs: 3000,
      timeEndMs: 3900,
    };

    const sources = readEvidenceClozeInput({
      runtime: { store },
      learnerId: 'local',
      revisionId: 'revision-one',
      segments: [movedSegment],
      options: { targetHiddenWordRatio: 0.5 },
      now,
    });

    expect(sources.alignmentValid).toBe(false);
    expect(sources.alignedWords).toBeUndefined();
  });
});

function alignment(): AudioTextAlignmentResult {
  const active = [
    {
      segmentId: 'segment-one',
      sourceStartOffset: 0,
      sourceEndOffset: 9,
      timeStartMs: 0,
      timeEndMs: 900,
      status: 'aligned' as const,
      confidence: 0.9,
      evidence: [],
    },
    {
      segmentId: 'segment-two',
      sourceStartOffset: 10,
      sourceEndOffset: 20,
      timeStartMs: 1000,
      timeEndMs: 2000,
      status: 'aligned' as const,
      confidence: 0.9,
      evidence: [],
    },
  ];
  return {
    schemaVersion: 1,
    documentId: 'document-one',
    status: 'needs_review',
    segments: active,
    words: [
      alignedWord('Dogs', 0, 4, 100, 300),
      alignedWord('run', 5, 8, 350, 500),
      alignedWord('Cats', 10, 14, 1100, 1300),
      alignedWord('jump', 15, 19, 1350, 1600),
    ],
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: 4,
    sourceWordCount: 4,
    timedWordCount: 4,
    confidence: 0.9,
    confidenceBasis: 'text_coverage',
    method: 'acoustic_forced_alignment',
    provider: null,
    expiredCues: [
      {
        ...active[1]!,
        reason: 'no_unique_match',
        ordinal: 1,
      },
    ],
    warnings: [],
  };
}

function alignedWord(
  text: string,
  sourceStartOffset: number,
  sourceEndOffset: number,
  timeStartMs: number,
  timeEndMs: number,
): AudioTextAlignmentResult['words'][number] {
  return {
    text,
    sourceStartOffset,
    sourceEndOffset,
    timeStartMs,
    timeEndMs,
    status: 'aligned',
    confidence: 0.9,
    evidence: [],
  };
}
