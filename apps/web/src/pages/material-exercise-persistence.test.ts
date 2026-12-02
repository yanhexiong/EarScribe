import { describe, expect, it } from 'vitest';
import type { ExerciseDetailView } from '../api/types';
import { exerciseBlankInputs } from './material-exercise-persistence';

const selection = { model: 'cloze-evidence', pMiss: 0.4, reasons: ['读得很快'], features: {} };
const remote = [
  {
    segmentId: 'segment_a',
    startOffset: 4,
    endOffset: 8,
    answer: 'fast',
    acceptedAnswers: [],
    metadataSource: 'model',
    targetLemma: 'fast',
    partOfSpeechHint: 'adjective',
    selection,
  },
] as unknown as ExerciseDetailView['blanks'];

describe('exerciseBlankInputs', () => {
  it('keeps what the server knows about a blank that stayed in place', () => {
    const [input] = exerciseBlankInputs(
      [
        {
          segmentId: 'segment_a',
          startOffset: 4,
          endOffset: 8,
          answer: 'fast',
          acceptedAnswers: ['quick'],
        },
      ],
      remote,
    );
    expect(input).toEqual({
      segmentId: 'segment_a',
      startOffset: 4,
      endOffset: 8,
      answer: 'fast',
      acceptedAnswers: ['quick'],
      metadataSource: 'model',
      targetLemma: 'fast',
      partOfSpeechHint: 'adjective',
      selection,
    });
  });

  it('treats a moved blank as the author’s own', () => {
    const [input] = exerciseBlankInputs(
      [
        {
          segmentId: 'segment_a',
          startOffset: 0,
          endOffset: 3,
          answer: 'Run',
          acceptedAnswers: [],
        },
      ],
      remote,
    );
    expect(input).toMatchObject({
      metadataSource: 'user',
      targetLemma: null,
      partOfSpeechHint: 'unknown',
    });
    expect(input).not.toHaveProperty('selection');
  });

  it('finds the prior blank through renumbered segments', () => {
    const [input] = exerciseBlankInputs(
      [
        {
          segmentId: 'segment_b',
          startOffset: 4,
          endOffset: 8,
          answer: 'fast',
          acceptedAnswers: [],
        },
      ],
      remote,
      (segmentId) => (segmentId === 'segment_b' ? 'segment_a' : segmentId),
    );
    expect(input).toMatchObject({ segmentId: 'segment_b', metadataSource: 'model', selection });
  });
});
