import { describe, expect, it } from 'vitest';
import type { Segment } from '@listening/contracts';
import { editableFromSegment } from './revision-segment-inputs';
import { mergeAutosavedSegments } from './transcript-autosave';

function segment(id: string, text: string, timeStartMs = 0, revisionId = 'r1'): Segment {
  return {
    id,
    revisionId,
    ordinal: 0,
    text,
    textStartOffset: 0,
    textEndOffset: text.length,
    timeStartMs,
    timeEndMs: timeStartMs + 1000,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: '2026-11-02T00:00:00.000Z',
  };
}

describe('merging an autosave result into the editor', () => {
  const sent = [
    editableFromSegment(segment('a', 'First line.对。')),
    editableFromSegment(segment('b', 'Second line.', 1000)),
  ];

  it('takes the server copy when nothing changed while the request was in flight', () => {
    const saved = [segment('a', 'First line.'), segment('b', 'Second line.', 1000)];
    const merged = mergeAutosavedSegments(sent, sent, saved);
    expect(merged.map((row) => row.text)).toEqual(['First line.', 'Second line.']);
    expect(merged[0]!.source).toBe(saved[0]);
  });

  it('keeps edits made during the request on top of the new saved base', () => {
    const current = [sent[0]!, { ...sent[1]!, text: 'Second line, edited.' }];
    const saved = [segment('a', 'First line.'), segment('b', 'Second line.', 1000)];
    const merged = mergeAutosavedSegments(current, sent, saved);
    expect(merged.map((row) => [row.text, row.source])).toEqual([
      ['First line.', saved[0]],
      ['Second line, edited.', saved[1]],
    ]);
  });

  it('drops sentences the server removed and keeps sentences added meanwhile', () => {
    const current = [...sent, editableFromSegment(segment('c', 'Added while saving.', 2000))];
    const merged = mergeAutosavedSegments(current, sent, [segment('b', 'Second line.', 1000)]);
    expect(merged.map((row) => row.id)).toEqual(['b', 'c']);
  });

  it('renames sentences to the working draft ids after a fork', () => {
    const current = [sent[0]!, { ...sent[1]!, startMs: 1100 }];
    const saved = [
      segment('a2', 'First line.', 0, 'r2'),
      segment('b2', 'Second line.', 1000, 'r2'),
    ];
    const merged = mergeAutosavedSegments(current, sent, saved, { a: 'a2', b: 'b2' });
    expect(merged.map((row) => [row.id, row.startMs, row.source.id])).toEqual([
      ['a2', 0, 'a2'],
      ['b2', 1100, 'b2'],
    ]);
  });
});
