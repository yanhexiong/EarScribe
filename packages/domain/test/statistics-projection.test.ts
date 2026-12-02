import { describe, expect, it } from 'vitest';
import { deriveStatsFromProjection } from '../src/statistics.js';

describe('projected statistics', () => {
  it('maps the compact SQL aggregates to the established response semantics', () => {
    const stats = deriveStatsFromProjection(
      { learnerId: 'local', from: '2026-10-01T00:00:00.000Z' },
      {
        submittedBlankCount: 7,
        correctBlankCount: 2,
        unansweredBlankCount: 1,
        distinctErrorObservationCount: 3,
        dueReviewCount: 4,
        errorFormCounts: { wrong_word: 2 },
        causeCounts: { typing_slip: 1 },
        errorFormOpportunityCounts: { noun_plural_omission: 5 },
      },
    );

    expect(stats).toEqual({
      learnerId: 'local',
      submittedBlankCount: 7,
      wrongBlankCount: 5,
      correctBlankCount: 2,
      unansweredBlankCount: 1,
      distinctErrorObservationCount: 3,
      independentSuccessCount: 2,
      dueReviewCount: 4,
      errorFormCounts: { wrong_word: 2 },
      causeCounts: { typing_slip: 1 },
      errorFormOpportunityCounts: { noun_plural_omission: 5 },
      from: '2026-10-01T00:00:00.000Z',
      to: null,
    });
  });
});
