import { expect, it } from 'vitest';
import { makeRevisionSegments, updateRevisionSegments } from '../src/revision-segments.js';

it('inherits acoustic advice only while its source text and boundaries are unchanged', () => {
  const now = () => '2026-11-02T00:00:00.000Z';
  const source = makeRevisionSegments(
    'revision',
    [
      {
        text: 'Wait here.',
        textStartOffset: 0,
        textEndOffset: 10,
        timeStartMs: 100,
        timeEndMs: 900,
        alignmentStatus: 'manual',
        playbackStartMs: 20,
        playbackEndMs: 1000,
        alignmentReview: {
          engine: 'ctc',
          confidence: 0.8,
          needsListeningReview: true,
          reasons: ['speech_onset_precedes_ctc'],
        },
      },
    ],
    () => 'segment',
    now,
  );
  const input = { id: 'segment', text: 'Wait here.', textStartOffset: 0, textEndOffset: 10 };
  const unchanged = updateRevisionSegments('revision', [input], source, () => 'new', now)[0]!;
  expect(unchanged.playbackStartMs).toBe(20);
  expect(unchanged.alignmentReview).toEqual(source[0]!.alignmentReview);
  for (const change of [{ timeStartMs: 200 }, { text: 'Stay here.' }]) {
    const edited = updateRevisionSegments(
      'revision',
      [{ ...input, ...change }],
      source,
      () => 'new',
      now,
    )[0]!;
    expect(edited.id).toBe('segment');
    expect(edited.alignmentStatus).toBe('manual');
    expect(edited.playbackStartMs).toBeUndefined();
    expect(edited.playbackEndMs).toBeUndefined();
    expect(edited.alignmentReview).toBeUndefined();
  }
});
