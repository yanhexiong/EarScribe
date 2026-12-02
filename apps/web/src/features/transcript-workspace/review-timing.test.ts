import { describe, expect, it } from 'vitest';
import type { Segment } from '@listening/contracts';
import { applyHoldTiming, applyTapEnd, applyTapTiming, timingOrder } from './review-timing';
import type { EditableTranscriptSegment } from './review-workspace-types';

function row(id: string, startMs: number | null = null, endMs: number | null = null) {
  const source = {
    id,
    revisionId: 'r1',
    ordinal: 0,
    text: id,
    textStartOffset: 0,
    textEndOffset: id.length,
    timeStartMs: startMs,
    timeEndMs: endMs,
    alignmentStatus: 'needs_review',
    excludedFromExercises: false,
    createdAt: '2026-11-03T00:00:00.000Z',
  } as Segment;
  return { id, text: id, startMs, endMs, excluded: false, source } as EditableTranscriptSegment;
}

const times = (rows: EditableTranscriptSegment[]) => rows.map((r) => [r.id, r.startMs, r.endMs]);

describe('manual timing', () => {
  it('skips excluded and metadata rows', () => {
    const rows = [row('a'), { ...row('b'), excluded: true }, row('c')];
    rows[2] = {
      ...rows[2]!,
      source: { ...rows[2]!.source, metadata: { key: 'title', value: 'c' } as Segment['metadata'] },
    };
    expect(timingOrder(rows)).toEqual(['a']);
  });

  it('hold mode covers the press and keeps a minimum length', () => {
    expect(times(applyHoldTiming([row('a')], 'a', 1000, 2400, 8000))).toEqual([['a', 1000, 2400]]);
    expect(times(applyHoldTiming([row('a')], 'a', 1000, 1050, 8000))).toEqual([['a', 1000, 1200]]);
    expect(times(applyHoldTiming([row('a')], 'a', 7900, 8100, 8000))).toEqual([['a', 7900, 8000]]);
  });

  it('tap mode starts the sentence and ends the one tapped before it', () => {
    let rows = [row('a'), row('b'), row('c')];
    rows = applyTapTiming(rows, 'a', 500, null);
    rows = applyTapTiming(rows, 'b', 2100, 'a');
    expect(times(rows)).toEqual([
      ['a', 500, 2100],
      ['b', 2100, null],
      ['c', null, null],
    ]);
    // K leaves a pause after b; the next tap does not reach back over it.
    rows = applyTapEnd(rows, 'b', 3000, 8000)!;
    rows = applyTapTiming(rows, 'c', 4200, null);
    expect(times(rows)).toEqual([
      ['a', 500, 2100],
      ['b', 2100, 3000],
      ['c', 4200, null],
    ]);
    expect(applyTapEnd(rows, 'c', 4300, 8000)).toBeNull();
  });

  it('a re-tap keeps an old end only when it still follows the new start', () => {
    expect(times(applyTapTiming([row('a', 1000, 3000)], 'a', 1500, null))).toEqual([
      ['a', 1500, 3000],
    ]);
    expect(times(applyTapTiming([row('a', 1000, 3000)], 'a', 2900, null))).toEqual([
      ['a', 2900, null],
    ]);
  });
});
