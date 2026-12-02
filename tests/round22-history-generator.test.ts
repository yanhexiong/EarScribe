import { expect, it } from 'vitest';
import {
  generateRound22HistoryFixture,
  type Round22HistoryFixture,
} from '../scripts/fixtures/round22-history-generator.js';
import { contextKey } from '../packages/domain/src/error-history.js';
import { stableJson } from '../packages/domain/src/text-normalization.js';

const ERROR_COUNT = 3_000;
const BASE_ATTEMPT_COUNT = 10_000;

it('keeps 3000 distinct error contexts and evidence fixed as attempts grow from 10k to 40k', () => {
  const baselineEvidenceSha256 = validateWorstFixture(
    generateRound22HistoryFixture({ mode: 'worst', totalAttempts: 10_000 }),
    10_000,
  );
  const expandedEvidenceSha256 = validateWorstFixture(
    generateRound22HistoryFixture({ mode: 'worst', totalAttempts: 40_000 }),
    40_000,
  );

  expect(expandedEvidenceSha256).toBe(baselineEvidenceSha256);
});

it('defaults to the ordinary R21 fixture without adding attempts', () => {
  const fixture = generateRound22HistoryFixture();

  expect(fixture.profile).toMatchObject({
    mode: 'ordinary',
    totalAttempts: BASE_ATTEMPT_COUNT,
    addedPastSuccessAttempts: 0,
  });
  expect(fixture.counts.attempts).toBe(BASE_ATTEMPT_COUNT);
  expect(fixture.snapshot.state.attempts).toHaveLength(BASE_ATTEMPT_COUNT);
});

function validateWorstFixture(fixture: Round22HistoryFixture, expectedAttempts: number): string {
  const { state } = fixture.snapshot;
  const attemptsById = new Map(state.attempts.map((attempt) => [attempt.id, attempt]));
  const sessionsById = new Map(state.sessions.map((session) => [session.id, session]));
  const versionsById = new Map(state.exerciseVersions.map((version) => [version.id, version]));
  const segmentsById = new Map(state.segments.map((segment) => [segment.id, segment]));
  const blanksById = new Map(state.blanks.map((blank) => [blank.id, blank]));
  const revisionsById = new Map(state.materialRevisions.map((revision) => [revision.id, revision]));
  const itemsById = new Map(state.learningItems.map((item) => [item.id, item]));
  const reviewCardsById = new Map(state.reviewCards.map((card) => [card.id, card]));
  const reviewEventsByAttemptId = new Map(
    state.reviewEvents.map((event) => [event.reviewAttemptId, event]),
  );
  const observationsByAttemptId = new Map<string, (typeof state.errorObservations)[number]>();
  for (const observation of state.errorObservations)
    if (observation.attemptId) observationsByAttemptId.set(observation.attemptId, observation);
  const analysesByObservationId = new Map(
    state.errorAnalyses.map((analysis) => [analysis.observationId, analysis]),
  );
  const receiptsBySubmissionId = new Map(
    state.idempotencyReceipts.map((receipt) => [receipt.submissionId, receipt]),
  );
  const sessionAttempts = new Map<string, typeof state.attempts>();
  const seenSessionSegments = new Set<string>();
  const seenReceipts = new Set<string>();

  expect(state.attempts).toHaveLength(expectedAttempts);
  expect(state.errorObservations).toHaveLength(ERROR_COUNT);
  expect(fixture.profile).toMatchObject({
    mode: 'worst',
    totalAttempts: expectedAttempts,
    addedPastSuccessAttempts: expectedAttempts - BASE_ATTEMPT_COUNT,
    uniqueObservedLexicalKeys: ERROR_COUNT,
    uniqueObservedForms: 1,
    uniqueObservedContexts: ERROR_COUNT,
    uniqueSegmentContexts: 30_000,
    observedFormLabels: ['noun_plural_omission'],
  });

  for (const attempt of state.attempts) {
    const session = sessionsById.get(attempt.sessionId);
    const version = versionsById.get(attempt.exerciseVersionId);
    const segment = segmentsById.get(attempt.segmentId);
    const pairKey = `${attempt.sessionId}:${attempt.segmentId}`;
    const receipt = receiptsBySubmissionId.get(attempt.submissionId);
    expect(session?.exerciseVersionId).toBe(attempt.exerciseVersionId);
    expect(version?.segmentIds).toContain(attempt.segmentId);
    expect(segment).toBeDefined();
    expect(seenSessionSegments.has(pairKey)).toBe(false);
    seenSessionSegments.add(pairKey);
    expect(receipt).toMatchObject({
      operation: 'dictation.submit',
      resultType: 'attempt',
      resultId: attempt.id,
    });
    expect(receipt?.canonicalRequest).toBe(
      stableJson({
        sessionId: attempt.sessionId,
        segmentId: attempt.segmentId,
        answersByBlank: attempt.answersByBlank,
        skippedBlankIds: attempt.skippedBlankIds,
      }),
    );
    expect(seenReceipts.has(attempt.submissionId)).toBe(false);
    seenReceipts.add(attempt.submissionId);
    const rows = sessionAttempts.get(attempt.sessionId) ?? [];
    rows.push(attempt);
    sessionAttempts.set(attempt.sessionId, rows);
  }

  for (const [sessionId, attempts] of sessionAttempts) {
    const session = sessionsById.get(sessionId);
    if (!session) throw new Error(`missing session ${sessionId}`);
    expect(session.version).toBe(attempts.length + 1);
    if (session.status === 'completed') {
      const last = [...attempts]
        .sort((left, right) => left.submittedAt.localeCompare(right.submittedAt))
        .at(-1);
      expect(session.completedAt).toBe(last?.submittedAt);
    }
  }

  const observations = state.errorObservations.filter(
    (observation) => observation.source === 'dictation',
  );
  const firstObservationAt = Math.min(
    ...observations.map((observation) => Date.parse(observation.observedAt)),
  );
  const errorWords = new Set<string>();
  const errorForms = new Set<string>();
  const errorContexts = new Set<string>();

  for (const observation of observations) {
    const attempt = observation.attemptId ? attemptsById.get(observation.attemptId) : undefined;
    const item = itemsById.get(observation.learningItemId);
    const analysis = analysesByObservationId.get(observation.id);
    const segment = segmentsById.get(observation.context.segmentId);
    const blank = blanksById.get(observation.blankId);
    if (!attempt || !item || !analysis || !segment || !blank)
      throw new Error(`broken error history relation for ${observation.id}`);
    if (!analysis.lexicalKey) throw new Error(`missing lexical key for ${analysis.id}`);
    const revision = revisionsById.get(segment.revisionId);
    if (!revision) throw new Error(`missing revision for ${segment.id}`);

    expect(observation.context.segmentText).toBe(segment.text);
    expect(segment.text.slice(blank.startOffset, blank.endOffset)).toBe(
      observation.canonicalAnswer,
    );
    expect(revision.correctedText.slice(segment.textStartOffset, segment.textEndOffset)).toBe(
      segment.text,
    );
    expect(observation.canonicalAnswer).toBe('dogs');
    expect(observation.rawAnswer).toBe('dog');
    expect(blank.answer).toBe(observation.canonicalAnswer);
    expect(blank.targetLemma).toMatch(/^canine_\d{4}$/u);
    expect(blank.partOfSpeechHint).toBe('noun');
    expect(item.targetText).toBe(observation.canonicalAnswer);
    expect(item.lexicalKey).toBe(blank.targetLemma);
    expect(item.contextKey).toBe(
      contextKey({
        materialId: observation.context.materialId,
        segmentId: segment.id,
        blankStartOffset: blank.startOffset,
        blankEndOffset: blank.endOffset,
      }),
    );
    expect(analysis.lexicalKey).toBe(item.lexicalKey);
    expect(analysis.formLabels).toEqual([
      {
        tag: 'noun_plural_omission',
        source: 'rule',
        status: 'suggested',
        confidence: 0.75,
        evidence: ['Synthetic noun plural omission opportunity.'],
      },
    ]);
    expect(attempt.outcomes[0]).toMatchObject({
      blankId: observation.blankId,
      answer: observation.rawAnswer,
      expectedAnswer: observation.canonicalAnswer,
      isCorrect: false,
    });
    errorWords.add(analysis.lexicalKey);
    errorForms.add(observation.rawAnswer);
    errorContexts.add(observation.context.segmentText);
  }

  const addedAttempts = state.attempts.filter((attempt) =>
    attempt.id.startsWith('attempt_prefill_'),
  );
  expect(addedAttempts).toHaveLength(expectedAttempts - BASE_ATTEMPT_COUNT);
  expect(
    addedAttempts.every((attempt) => Date.parse(attempt.submittedAt) < firstObservationAt),
  ).toBe(true);
  expect(
    addedAttempts.every((attempt) =>
      attempt.outcomes.every((outcome) => outcome.isCorrect && outcome.state === 'answered'),
    ),
  ).toBe(true);
  expect(errorWords.size).toBe(ERROR_COUNT);
  expect(errorForms).toEqual(new Set(['dog']));
  expect(errorContexts.size).toBe(ERROR_COUNT);
  expect(new Set(state.segments.map((segment) => segment.text)).size).toBe(30_000);
  expect(fixture.counts.attempts).toBe(expectedAttempts);

  for (const attempt of state.attempts) {
    const baseIndex = /^attempt_(\d+)$/u.exec(attempt.id)?.[1];
    const wrong = baseIndex !== undefined && Number(baseIndex) < ERROR_COUNT;
    expect(attempt.answersByBlank[attempt.outcomes[0]?.blankId ?? '']).toBe(wrong ? 'dog' : 'dogs');
    expect(attempt.outcomes[0]).toMatchObject({
      answer: wrong ? 'dog' : 'dogs',
      expectedAnswer: 'dogs',
      isCorrect: !wrong,
    });
  }

  for (const reviewAttempt of state.reviewAttempts) {
    const card = reviewCardsById.get(reviewAttempt.cardId);
    const item = card && itemsById.get(card.learningItemId);
    const event = reviewEventsByAttemptId.get(reviewAttempt.id);
    const receipt = receiptsBySubmissionId.get(reviewAttempt.submissionId);
    expect(card).toBeDefined();
    expect(item).toBeDefined();
    expect(event?.cardId).toBe(reviewAttempt.cardId);
    expect(event?.scheduledCard.version).toBe(2);
    expect(reviewAttempt.isCorrect).toBe(true);
    expect(reviewAttempt.answer).toBe(item?.targetText);
    expect(reviewAttempt.answer).toBe('dogs');
    expect(receipt?.canonicalRequest).toBe(
      stableJson({
        cardId: reviewAttempt.cardId,
        expectedCardVersion: reviewAttempt.cardVersion,
        answer: 'dogs',
        skipped: reviewAttempt.skipped,
      }),
    );
  }

  return fixture.profile.historyEvidenceSha256;
}
