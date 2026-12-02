import { expect, it } from 'vitest';
import {
  createSyntheticWav,
  generateRound21HistoryFixture,
} from '../scripts/fixtures/round21-history-generator.js';

it('generates the requested linked history volume with published and editable material states', () => {
  const fixture = generateRound21HistoryFixture();
  const { state } = fixture.snapshot;

  expect(fixture.counts).toEqual({
    materials: 200,
    segments: 30_000,
    attempts: 10_000,
    learningItems: 3_000,
    errorObservations: 3_000,
    errorAnalyses: 3_000,
    reviewCards: 3_000,
    reviewAttempts: 1_000,
    reviewEvents: 1_000,
    jobs: 21,
  });
  expect(state.materialRevisions.filter((revision) => revision.status === 'ready')).toHaveLength(
    191,
  );
  expect(state.materialRevisions.filter((revision) => revision.status === 'draft')).toHaveLength(9);

  const segmentIds = new Set(state.segments.map((segment) => segment.id));
  const blankIds = new Set(state.blanks.map((blank) => blank.id));
  const attemptIds = new Set(state.attempts.map((attempt) => attempt.id));
  const learningItemIds = new Set(state.learningItems.map((item) => item.id));
  const observationIds = new Set(state.errorObservations.map((item) => item.id));
  const reviewAttemptIds = new Set(state.reviewAttempts.map((attempt) => attempt.id));
  const reviewCardIds = new Set(state.reviewCards.map((card) => card.id));
  const reviewObservationIds = new Set(
    state.errorObservations.flatMap((observation) =>
      observation.reviewAttemptId ? [observation.reviewAttemptId] : [],
    ),
  );
  const blanksById = new Map(state.blanks.map((blank) => [blank.id, blank]));
  const segmentsById = new Map(state.segments.map((segment) => [segment.id, segment]));

  expect(
    state.attempts.every(
      (attempt) =>
        segmentIds.has(attempt.segmentId) &&
        blankIds.has(attempt.outcomes[0]?.blankId ?? '') &&
        state.sessions.some((session) => session.id === attempt.sessionId),
    ),
  ).toBe(true);
  expect(
    state.errorObservations.every(
      (item) => attemptIds.has(item.attemptId ?? '') && learningItemIds.has(item.learningItemId),
    ),
  ).toBe(true);
  expect(state.errorAnalyses.every((item) => observationIds.has(item.observationId))).toBe(true);
  expect(new Set(state.learningItems.map((item) => item.lexicalKey)).size).toBeGreaterThanOrEqual(
    64,
  );
  expect(
    state.learningItems.every((item) => {
      const blank = blanksById.get(item.blankId);
      const segment = segmentsById.get(item.segmentId);
      return (
        blank !== undefined &&
        segment !== undefined &&
        item.targetText === blank.answer &&
        item.lexicalKey === blank.targetLemma &&
        segment.text.slice(blank.startOffset, blank.endOffset) === blank.answer
      );
    }),
  ).toBe(true);
  expect(state.reviewAttempts.every((attempt) => attempt.isCorrect)).toBe(true);
  expect(state.reviewAttempts.every((attempt) => !reviewObservationIds.has(attempt.id))).toBe(true);
  expect(
    state.reviewEvents.every(
      (event) =>
        reviewAttemptIds.has(event.reviewAttemptId) &&
        reviewCardIds.has(event.cardId) &&
        event.scheduledCard.id === event.cardId &&
        event.rating === 'good' &&
        Date.parse(event.reviewedAt) > Date.parse('2026-10-30T00:50:00.000Z'),
    ),
  ).toBe(true);
  expect(
    state.sessions
      .filter((session) => session.status === 'completed')
      .every((session) => {
        const attempts = state.attempts.filter((attempt) => attempt.sessionId === session.id);
        return attempts.at(-1)?.submittedAt === session.completedAt;
      }),
  ).toBe(true);
  expect(fixture.operationIds.submitSessionIds).toHaveLength(9);
  expect(fixture.operationIds.editRevisionIds).toHaveLength(9);
});

it('creates one valid synthetic PCM WAV with matching metadata', () => {
  const bytes = createSyntheticWav(8_000, 1);
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.toString('ascii', 8, 12)).toBe('WAVE');
  expect(bytes.readUInt32LE(40)).toBe(16_000);
  expect(bytes.length).toBe(16_044);
});
