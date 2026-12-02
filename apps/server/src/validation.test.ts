import { describe, expect, it } from 'vitest';
import { revision } from './validation.js';

describe('revision segment timing validation', () => {
  const base = {
    correctedText: 'A sentence.',
    transcriptKind: 'edited',
    segments: [
      {
        text: 'A sentence.',
        textStartOffset: 0,
        textEndOffset: 11,
      },
    ],
  };

  it('accepts a deliberately cleared interval with null timestamps', () => {
    expect(
      revision.safeParse({
        ...base,
        segments: [
          { ...base.segments[0], timingCleared: true, timeStartMs: null, timeEndMs: null },
        ],
      }).success,
    ).toBe(true);
  });

  it('rejects timestamps paired with a deliberately cleared interval', () => {
    expect(
      revision.safeParse({
        ...base,
        segments: [{ ...base.segments[0], timingCleared: true, timeStartMs: 0, timeEndMs: 1000 }],
      }).success,
    ).toBe(false);
  });

  it('accepts and validates the optional pending translation marker', () => {
    expect(
      revision.safeParse({
        ...base,
        segments: [{ ...base.segments[0], translationNeedsReview: true }],
      }).success,
    ).toBe(true);
    expect(
      revision.safeParse({
        ...base,
        segments: [{ ...base.segments[0], translationNeedsReview: 'pending' }],
      }).success,
    ).toBe(false);
  });
});
