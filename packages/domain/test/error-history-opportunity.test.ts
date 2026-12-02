import {
  createEmptyState,
  type AppState,
  type ErrorFormTag,
  type PartOfSpeech,
} from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { aggregateErrorHistory } from '../src/error-history.js';
import type { LinguisticAnalyzerPort, LinguisticEvidence } from '../src/ports/linguistics.js';

const observedAt = '2026-10-01T00:00:00.000Z';

function makeState(tag: ErrorFormTag, partOfSpeech: PartOfSpeech): AppState {
  const state = createEmptyState({
    id: 'local',
    timeZone: 'Asia/Shanghai',
    createdAt: observedAt,
  });
  const answer = partOfSpeech === 'verb' ? 'walks' : 'dogs';
  const segmentText = (suffix: string) =>
    partOfSpeech === 'verb' ? `She walks ${suffix}.` : `They saw dogs ${suffix}.`;
  const segmentA = segment('segment-a', segmentText('today'));
  const segmentB = segment('segment-b', segmentText('yesterday'));
  segmentB.textStartOffset = segmentA.text.length + 1;
  segmentB.textEndOffset = segmentB.textStartOffset + segmentB.text.length;
  const blankA = blank('blank-a', segmentA, answer, partOfSpeech);
  const blankB = blank('blank-b', segmentB, answer, partOfSpeech);
  state.materials.push({
    id: 'material',
    learnerId: 'local',
    title: 'Fixture',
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
    durationMs: 20_000,
    currentRevisionId: 'revision',
    createdAt: observedAt,
    updatedAt: observedAt,
    archivedAt: null,
  });
  state.materialRevisions.push({
    id: 'revision',
    materialId: 'material',
    revisionNumber: 1,
    parentRevisionId: null,
    version: 1,
    rawText: null,
    transcriptText: null,
    correctedText: `${segmentA.text}\n${segmentB.text}`,
    transcriptKind: 'provided',
    status: 'ready',
    createdAt: observedAt,
    publishedAt: observedAt,
    archivedAt: null,
  });
  state.segments.push(segmentA, segmentB);
  state.exerciseVersions.push({
    id: 'exercise-version',
    exerciseId: 'exercise',
    versionNumber: 1,
    version: 1,
    materialRevisionId: 'revision',
    title: 'Fixture',
    mode: 'manual',
    status: 'ready',
    segmentIds: [segmentA.id, segmentB.id],
    blankIds: [blankA.id, blankB.id],
    generationSettings: {},
    createdAt: observedAt,
    publishedAt: observedAt,
  });
  state.blanks.push(blankA, blankB);
  const lexicalKey = partOfSpeech === 'verb' ? 'walk' : 'dog';
  state.learningItems.push(
    learningItem('item-a', blankA, lexicalKey),
    learningItem('item-b', blankB, lexicalKey),
  );
  state.errorObservations.push({
    id: 'observation',
    learnerId: 'local',
    learningItemId: 'item-a',
    source: 'dictation',
    attemptId: 'wrong-attempt',
    reviewAttemptId: null,
    blankId: blankA.id,
    canonicalAnswer: answer,
    rawAnswer: partOfSpeech === 'verb' ? 'walk' : 'dog',
    responseState: 'answered',
    context: {
      materialId: 'material',
      materialRevisionId: 'revision',
      exerciseVersionId: 'exercise-version',
      segmentId: segmentA.id,
      segmentText: segmentA.text,
      timeStartMs: 0,
      timeEndMs: 10_000,
      blankStartOffset: blankA.startOffset,
      blankEndOffset: blankA.endOffset,
    },
    observedAt,
    invalidatedAt: null,
    invalidationReason: null,
  });
  state.errorAnalyses.push({
    id: 'analysis',
    observationId: 'observation',
    version: 1,
    supersedesAnalysisId: null,
    lexicalKey: partOfSpeech === 'verb' ? 'walk' : 'dog',
    formLabels: [{ tag, source: 'rule', status: 'suggested', confidence: 0.7, evidence: [] }],
    causeLabels: [],
    createdAt: observedAt,
  });
  return state;
}

function segment(id: string, text: string) {
  return {
    id,
    revisionId: 'revision',
    ordinal: id === 'segment-a' ? 0 : 1,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs: id === 'segment-a' ? 0 : 10_000,
    timeEndMs: id === 'segment-a' ? 10_000 : 20_000,
    alignmentStatus: 'aligned' as const,
    excludedFromExercises: false,
    createdAt: observedAt,
  };
}

function blank(
  id: string,
  target: ReturnType<typeof segment>,
  answer: string,
  partOfSpeechHint: PartOfSpeech,
) {
  const startOffset = target.text.indexOf(answer);
  return {
    id,
    exerciseVersionId: 'exercise-version',
    segmentId: target.id,
    startOffset,
    endOffset: startOffset + answer.length,
    answer,
    acceptedAnswers: [answer],
    targetLemma: answer === 'walks' ? 'walk' : 'dog',
    partOfSpeechHint,
    metadataSource: 'user' as const,
  };
}

function learningItem(id: string, target: ReturnType<typeof blank>, lexicalKey: string) {
  return {
    id,
    learnerId: 'local',
    version: 1,
    contextKey: `material:${target.segmentId}:${target.startOffset}:${target.endOffset}`,
    exerciseVersionId: 'exercise-version',
    segmentId: target.segmentId,
    blankId: target.id,
    targetText: target.answer,
    lexicalKey,
    favorite: false,
    paused: false,
    createdAt: observedAt,
    updatedAt: observedAt,
    archivedAt: null,
  };
}

function addSuccessfulAttempt(
  state: AppState,
  id: string,
  segmentId: string,
  blankId: string,
  submittedAt: string,
) {
  const target = state.blanks.find((item) => item.id === blankId)!;
  state.attempts.push({
    id,
    learnerId: 'local',
    sessionId: 'session',
    exerciseVersionId: 'exercise-version',
    segmentId,
    submissionId: `${id}-submission`,
    answersByBlank: { [blankId]: target.answer },
    skippedBlankIds: [],
    outcomes: [
      {
        blankId,
        answer: target.answer,
        state: 'answered',
        expectedAnswer: target.answer,
        isCorrect: true,
      },
    ],
    submittedBlankCount: 1,
    correctBlankCount: 1,
    wrongBlankCount: 0,
    submittedAt,
  });
}

function addSuccessfulReview(state: AppState, observedAt: string) {
  state.reviewCards.push({
    id: 'card',
    learnerId: 'local',
    learningItemId: 'item-b',
    status: 'new',
    suspensionReason: null,
    suspendedFromStatus: null,
    version: 1,
    dueAt: observedAt,
    schedulerData: null,
    createdAt: observedAt,
    updatedAt: observedAt,
    archivedAt: null,
  });
  state.reviewAttempts.push({
    id: 'review-success',
    learnerId: 'local',
    cardId: 'card',
    cardVersion: 1,
    submissionId: 'review-success-submission',
    answer: state.blanks[1]!.answer,
    skipped: false,
    isCorrect: true,
    suggestedRating: 'good',
    observedAt,
  });
}

function makeAnalyzer() {
  const inspected: string[] = [];
  const analyzer: LinguisticAnalyzerPort = {
    inspect(input): LinguisticEvidence {
      inspected.push(input.expectedAnswer);
      return {
        expectedTokens: [input.expectedAnswer],
        submittedTokens: [input.submittedAnswer],
        changes: [],
        partOfSpeech: input.partOfSpeechHint ?? 'unknown',
        posEvidence: [],
        lemma: 'dog',
        expectedNounSingular: input.partOfSpeechHint === 'noun' ? 'dog' : null,
        expectedVerbInfinitive: input.partOfSpeechHint === 'verb' ? 'walk' : null,
        expectedAdjectiveBase: null,
        submittedLooksLikeKnownWord: true,
        expectedLooksLikeKnownWord: true,
        editDistance: null,
      };
    },
  };
  return { analyzer, inspected };
}

describe('error history opportunity evidence', () => {
  it.each(['spelling_difference_candidate', 'other_inflection_difference'] as const)(
    '%s does not analyze successful attempts or reviews as form opportunities',
    (tag) => {
      const state = makeState(tag, 'noun');
      addSuccessfulAttempt(state, 'success-a', 'segment-a', 'blank-a', '2026-10-02T00:00:00.000Z');
      addSuccessfulReview(state, '2026-10-03T00:00:00.000Z');
      const { analyzer, inspected } = makeAnalyzer();

      const groups = aggregateErrorHistory(
        state,
        { learnerId: 'local', kind: 'error_form', key: tag },
        analyzer,
      );

      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({ key: tag, independentSuccessCount: 0 });
      expect(inspected).toEqual([]);
    },
  );

  it.each([
    ['noun_plural_omission', 'noun', 'dogs'],
    ['verb_inflection_difference', 'verb', 'walks'],
  ] as const)(
    '%s keeps repeated-context, independent-attempt, and review evidence',
    (tag, partOfSpeech, answer) => {
      const state = makeState(tag, partOfSpeech);
      addSuccessfulAttempt(state, 'repeat-a', 'segment-a', 'blank-a', '2026-10-02T00:00:00.000Z');
      addSuccessfulAttempt(state, 'repeat-b', 'segment-a', 'blank-a', '2026-10-03T00:00:00.000Z');
      addSuccessfulAttempt(
        state,
        'independent',
        'segment-b',
        'blank-b',
        '2026-10-04T00:00:00.000Z',
      );
      addSuccessfulReview(state, '2026-10-05T00:00:00.000Z');
      const { analyzer, inspected } = makeAnalyzer();

      const groups = aggregateErrorHistory(
        state,
        { learnerId: 'local', kind: 'error_form', key: tag },
        analyzer,
      );

      expect(state.blanks[0]?.answer).toBe(answer);
      expect(groups[0]).toMatchObject({
        key: tag,
        independentSuccessAttemptIds: ['independent'],
        repeatedContextSuccessAttemptIds: ['repeat-a', 'repeat-b'],
        successfulReviewAttemptIds: ['review-success'],
        independentSuccessCount: 1,
        occurrenceCount: 1,
      });
      expect(inspected).toHaveLength(4);
    },
  );

  it('preserves the complete spelling and lexical response without impossible opportunity analysis', () => {
    const state = makeState('spelling_difference_candidate', 'noun');
    addSuccessfulAttempt(state, 'independent', 'segment-b', 'blank-b', '2026-10-02T00:00:00.000Z');
    addSuccessfulReview(state, '2026-10-03T00:00:00.000Z');
    const { analyzer, inspected } = makeAnalyzer();
    const groups = aggregateErrorHistory(state, { learnerId: 'local' }, analyzer);
    expect(groups).toHaveLength(2);
    expect(groups.find((group) => group.kind === 'lexical_item')).toMatchObject({
      key: 'dog',
      independentSuccessAttemptIds: ['independent'],
      successfulReviewAttemptIds: ['review-success'],
    });
    expect(groups.find((group) => group.kind === 'error_form')).toMatchObject({
      key: 'spelling_difference_candidate',
      occurrenceCount: 1,
      independentSuccessAttemptIds: [],
      successfulReviewAttemptIds: [],
    });
    expect(inspected).toEqual([]);
  });

  it('does not run form classifiers for a lexical-only query', () => {
    const state = makeState('noun_plural_omission', 'noun');
    addSuccessfulAttempt(
      state,
      'lexical-success',
      'segment-b',
      'blank-b',
      '2026-10-02T00:00:00.000Z',
    );
    addSuccessfulReview(state, '2026-10-03T00:00:00.000Z');
    const { analyzer, inspected } = makeAnalyzer();

    const groups = aggregateErrorHistory(
      state,
      { learnerId: 'local', kind: 'lexical_item', key: 'DOG' },
      analyzer,
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      kind: 'lexical_item',
      key: 'dog',
      independentSuccessAttemptIds: ['lexical-success'],
      successfulReviewAttemptIds: ['review-success'],
    });
    expect(inspected).toEqual([]);
  });
});
