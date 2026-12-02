import { describe, expect, it } from 'vitest';
import {
  aggregateIndexedErrorHistory,
  type IndexedErrorMembership,
  type IndexedErrorCorrection,
  type IndexedHistorySuccess,
} from '../src/indexed-error-history.js';

const memberships: IndexedErrorMembership[] = [
  {
    observationId: 'observation-a',
    learnerId: 'local',
    kind: 'lexical_item',
    key: ' DOG ',
    observedAt: '2026-10-01T00:00:00.000Z',
    source: 'dictation',
    contextKey: 'material-a:segment-a:4:7',
    attemptId: 'attempt-a',
  },
  {
    observationId: 'observation-a',
    learnerId: 'local',
    kind: 'error_form',
    key: 'spelling_difference_candidate',
    observedAt: '2026-10-01T00:00:00.000Z',
    source: 'dictation',
    contextKey: 'material-a:segment-a:4:7',
    attemptId: 'attempt-a',
  },
  {
    observationId: 'observation-b',
    learnerId: 'local',
    kind: 'lexical_item',
    key: 'dog',
    observedAt: '2026-10-02T00:00:00.000Z',
    source: 'dictation',
    contextKey: 'material-a:segment-a:4:7',
    attemptId: 'attempt-b',
  },
  {
    observationId: 'observation-b',
    learnerId: 'local',
    kind: 'error_form',
    key: 'undetermined',
    observedAt: '2026-10-02T00:00:00.000Z',
    source: 'dictation',
    contextKey: 'material-a:segment-a:4:7',
    attemptId: 'attempt-b',
  },
  {
    observationId: 'observation-c',
    learnerId: 'local',
    kind: 'lexical_item',
    key: 'DOG',
    observedAt: '2026-10-03T00:00:00.000Z',
    source: 'review',
    contextKey: 'material-b:segment-c:1:4',
    attemptId: null,
  },
];

const corrections: IndexedErrorCorrection[] = [
  { attemptId: 'attempt-a', correctionId: 'correction-z' },
  { attemptId: 'attempt-a', correctionId: 'correction-a' },
];

const successes: IndexedHistorySuccess[] = [
  {
    source: 'dictation',
    sourceId: 'same-context-success',
    learnerId: 'local',
    kind: 'lexical_item',
    key: 'dog',
    observedAt: '2026-10-04T00:00:00.000Z',
    contextKey: 'material-a:segment-a:4:7',
  },
  {
    source: 'dictation',
    sourceId: 'independent-success',
    learnerId: 'local',
    kind: 'lexical_item',
    key: 'dog',
    observedAt: '2026-10-05T00:00:00.000Z',
    contextKey: 'material-c:segment-d:0:3',
  },
  {
    source: 'review',
    sourceId: 'review-success',
    learnerId: 'local',
    kind: 'lexical_item',
    key: 'dog',
    observedAt: '2026-10-06T00:00:00.000Z',
    contextKey: null,
  },
  {
    source: 'dictation',
    sourceId: 'too-early-success',
    learnerId: 'local',
    kind: 'lexical_item',
    key: 'dog',
    observedAt: '2026-10-02T00:00:00.000Z',
    contextKey: 'material-c:segment-d:0:3',
  },
];

describe('indexed error history DTO aggregation', () => {
  it('restores complete groups with context, correction, review and success evidence', () => {
    const groups = aggregateIndexedErrorHistory(memberships, corrections, successes, {
      learnerId: 'local',
    });
    const lexical = groups.find((group) => group.kind === 'lexical_item');
    const spelling = groups.find((group) => group.key === 'spelling_difference_candidate');
    const undetermined = groups.find((group) => group.key === 'undetermined');

    expect(lexical).toEqual({
      id: 'lexical_item:dog',
      learnerId: 'local',
      kind: 'lexical_item',
      key: 'dog',
      label: 'dog',
      observationIds: ['observation-a', 'observation-b', 'observation-c'],
      independentSuccessAttemptIds: ['independent-success'],
      repeatedContextSuccessAttemptIds: ['same-context-success'],
      correctionIds: ['correction-a', 'correction-z'],
      reviewObservationIds: ['observation-c'],
      successfulReviewAttemptIds: ['review-success'],
      occurrenceCount: 3,
      independentSuccessCount: 1,
      firstObservedAt: '2026-10-01T00:00:00.000Z',
      lastObservedAt: '2026-10-03T00:00:00.000Z',
      contextKeys: ['material-a:segment-a:4:7', 'material-b:segment-c:1:4'],
      distinctContextCount: 2,
      statusCoverage: 'complete',
    });
    expect(spelling).toMatchObject({
      key: 'spelling_difference_candidate',
      label: 'spelling difference candidate',
      correctionIds: ['correction-a', 'correction-z'],
      occurrenceCount: 1,
    });
    expect(undetermined).toMatchObject({ key: 'undetermined', statusCoverage: 'partial' });
  });

  it('normalizes lexical filters and returns only the requested full group', () => {
    const groups = aggregateIndexedErrorHistory(memberships, corrections, successes, {
      learnerId: 'local',
      kind: 'lexical_item',
      key: ' DOG ',
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.id).toBe('lexical_item:dog');
    expect(groups[0]?.successfulReviewAttemptIds).toEqual(['review-success']);
  });
});
