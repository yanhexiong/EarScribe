import { DatabaseSync } from 'node:sqlite';
import {
  createEmptyState,
  type AppState,
  type Exercise,
  type ExerciseVersion,
  type Material,
  type MaterialRevision,
  type Segment,
  type StudySession,
} from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { insertStateRow } from './migration.js';
import { createCurrentSchema } from './schema.js';
import { encodeState } from './state-codec.js';
import { loadStateForScope } from './state-scope.js';

const now = '2026-10-29T00:00:00.000Z';

function fixtureState(): AppState {
  const state = createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: now });
  for (const [id, title] of [
    ['material-a', 'Current material'],
    ['material-b', 'History material'],
  ]) {
    const material: Material = {
      id,
      learnerId: 'local',
      title,
      source: 'manual',
      sourceItemId: null,
      sourceUrl: null,
      series: null,
      chapter: null,
      narrator: null,
      language: 'en',
      difficulty: null,
      intendedUse: 'unknown',
      mediaId: null,
      durationMs: 5000,
      currentRevisionId: `revision-${id.slice(-1)}`,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    state.materials.push(material);

    const revision: MaterialRevision = {
      id: `revision-${id.slice(-1)}`,
      materialId: id,
      revisionNumber: 1,
      parentRevisionId: null,
      version: 1,
      rawText: null,
      transcriptText: null,
      correctedText: `Text for ${id}`,
      transcriptKind: 'provided',
      status: 'ready',
      createdAt: now,
      publishedAt: now,
      archivedAt: null,
    };
    state.materialRevisions.push(revision);

    const exercise: Exercise = {
      id: `exercise-${id.slice(-1)}`,
      learnerId: 'local',
      materialId: id,
      createdAt: now,
      archivedAt: null,
    };
    state.exercises.push(exercise);

    const segmentCount = id === 'material-b' ? 2 : 1;
    const segmentIds = Array.from(
      { length: segmentCount },
      (_, index) => `segment-${id.slice(-1)}-${index + 1}`,
    );
    const versionId = `version-${id.slice(-1)}`;
    const blankIds = segmentIds.map((_, index) => `blank-${id.slice(-1)}-${index + 1}`);
    state.segments.push(
      ...segmentIds.map<Segment>((segmentId, index) => ({
        id: segmentId,
        revisionId: revision.id,
        ordinal: index + 1,
        text: `Sentence ${index + 1} for ${id}`,
        textStartOffset: 0,
        textEndOffset: 20,
        timeStartMs: index * 1000,
        timeEndMs: (index + 1) * 1000,
        alignmentStatus: 'manual',
        excludedFromExercises: false,
        createdAt: now,
      })),
    );
    const version: ExerciseVersion = {
      id: versionId,
      exerciseId: exercise.id,
      versionNumber: 1,
      version: 1,
      materialRevisionId: revision.id,
      title: title,
      mode: 'manual',
      status: 'ready',
      segmentIds,
      blankIds,
      generationSettings: {},
      createdAt: now,
      publishedAt: now,
    };
    state.exerciseVersions.push(version);
    state.blanks.push(
      ...segmentIds.map((segmentId, index) => ({
        id: blankIds[index]!,
        exerciseVersionId: versionId,
        segmentId,
        startOffset: 0,
        endOffset: 1,
        answer: 'a',
        acceptedAnswers: ['a'],
        targetLemma: null,
        partOfSpeechHint: 'unknown' as const,
        metadataSource: null,
      })),
    );
  }

  const session: StudySession = {
    id: 'session-a',
    learnerId: 'local',
    exerciseVersionId: 'version-a',
    status: 'in_progress',
    currentSegmentId: 'segment-a-1',
    startedAt: now,
    completedAt: null,
    version: 1,
  };
  const historySession: StudySession = {
    id: 'session-b',
    learnerId: 'local',
    exerciseVersionId: 'version-b',
    status: 'completed',
    currentSegmentId: 'segment-b-1',
    startedAt: now,
    completedAt: now,
    version: 2,
  };
  state.sessions.push(session, historySession);
  state.attempts.push({
    id: 'attempt-b',
    learnerId: 'local',
    sessionId: historySession.id,
    exerciseVersionId: historySession.exerciseVersionId,
    segmentId: 'segment-b-1',
    submissionId: 'submission-b',
    answersByBlank: { 'blank-b-1': 'a' },
    skippedBlankIds: [],
    outcomes: [
      {
        blankId: 'blank-b-1',
        answer: 'a',
        state: 'answered',
        expectedAnswer: 'a',
        isCorrect: true,
      },
    ],
    submittedBlankCount: 1,
    correctBlankCount: 1,
    wrongBlankCount: 0,
    submittedAt: now,
  });
  // A prior failed review makes the later successful dictation in B relevant recall evidence.
  const failedAt = '2026-10-28T23:59:00.000Z';
  state.learningItems.push({
    id: 'item-a',
    learnerId: 'local',
    version: 1,
    contextKey: 'material-a:segment-a-1:0:1',
    exerciseVersionId: 'version-a',
    segmentId: 'segment-a-1',
    blankId: 'blank-a-1',
    targetText: 'a',
    lexicalKey: 'a',
    favorite: true,
    paused: false,
    createdAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
  });
  state.reviewCards.push({
    id: 'card-a',
    learnerId: 'local',
    learningItemId: 'item-a',
    status: 'new',
    suspensionReason: null,
    suspendedFromStatus: null,
    version: 1,
    dueAt: failedAt,
    schedulerData: null,
    createdAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
  });
  state.reviewAttempts.push({
    id: 'review-a',
    learnerId: 'local',
    cardId: 'card-a',
    cardVersion: 1,
    submissionId: 'review-submission-a',
    answer: 'b',
    skipped: false,
    isCorrect: false,
    suggestedRating: 'again',
    observedAt: failedAt,
  });
  state.errorObservations.push({
    id: 'observation-a',
    learnerId: 'local',
    learningItemId: 'item-a',
    source: 'review',
    attemptId: null,
    reviewAttemptId: 'review-a',
    blankId: 'blank-a-1',
    canonicalAnswer: 'a',
    rawAnswer: 'b',
    responseState: 'answered',
    context: {
      materialId: 'material-a',
      materialRevisionId: 'revision-a',
      exerciseVersionId: 'version-a',
      segmentId: 'segment-a-1',
      segmentText: state.segments[0]!.text,
      timeStartMs: 0,
      timeEndMs: 1000,
      blankStartOffset: 0,
      blankEndOffset: 1,
    },
    observedAt: failedAt,
    invalidatedAt: null,
    invalidationReason: null,
  });
  state.idempotencyReceipts.push({
    id: 'receipt-b',
    operation: 'dictation.submit',
    submissionId: 'submission-b',
    canonicalRequest: JSON.stringify({ sessionId: historySession.id }),
    resultType: 'attempt',
    resultId: 'attempt-b',
    createdAt: now,
  });
  return state;
}

function persistFixture(db: DatabaseSync, state: AppState): void {
  createCurrentSchema(db);
  const encoded = encodeState(state);
  db.prepare('INSERT INTO state_meta(id,json,arrays_json) VALUES(1,?,?)').run(
    encoded.metadataJson,
    encoded.arraysJson,
  );
  for (const row of encoded.rows) insertStateRow((sql) => db.prepare(sql), row);
}

describe('normalized aggregate scope loading', () => {
  it('loads a successful cross-material history parent chain without unattempted segments', () => {
    const state = fixtureState();
    const db = new DatabaseSync(':memory:');
    try {
      persistFixture(db, state);
      const loaded = loadStateForScope(
        state,
        {
          aggregate: 'sessionSubmission',
          id: 'session-a',
          learnerId: 'local',
          receipt: { operation: 'dictation.submit', submissionId: 'submission-b' },
        },
        (sql) => db.prepare(sql),
      );

      expect(loaded.rootFound).toBe(true);
      expect(loaded.state.learners.map((learner) => learner.id)).toEqual(['local']);
      expect(loaded.state.materials.map((material) => material.id).sort()).toEqual([
        'material-a',
        'material-b',
      ]);
      expect(loaded.state.materialRevisions.map((revision) => revision.id).sort()).toEqual([
        'revision-a',
        'revision-b',
      ]);
      expect(loaded.state.exercises.map((exercise) => exercise.id).sort()).toEqual([
        'exercise-a',
        'exercise-b',
      ]);
      expect(loaded.state.exerciseVersions.map((version) => version.id).sort()).toEqual([
        'version-a',
        'version-b',
      ]);
      expect(loaded.state.attempts.map((attempt) => attempt.id)).toEqual(['attempt-b']);
      expect(loaded.state.idempotencyReceipts.map((receipt) => receipt.id)).toEqual(['receipt-b']);
      expect(loaded.state.segments.map((segment) => segment.id).sort()).toEqual([
        'segment-a-1',
        'segment-b-1',
      ]);
      expect(loaded.state.blanks.map((blank) => blank.id).sort()).toEqual([
        'blank-a-1',
        'blank-b-1',
      ]);
    } finally {
      db.close();
    }
  });

  it('returns a typed empty projection when the requested root is absent', () => {
    const state = fixtureState();
    const db = new DatabaseSync(':memory:');
    try {
      persistFixture(db, state);
      const loaded = loadStateForScope(
        state,
        { aggregate: 'material', id: 'missing-material' },
        (sql) => db.prepare(sql),
      );
      expect(loaded.rootFound).toBe(false);
      expect(loaded.state.materials).toEqual([]);
      expect(loaded.state.learners).toEqual([]);
    } finally {
      db.close();
    }
  });
});
