import { describe, expect, it } from 'vitest';
import { resolveSegmentStarts } from './segment-timing';

describe('resolveSegmentStarts', () => {
  it('does not restore a start explicitly cleared by the learner', () => {
    const result = resolveSegmentStarts(
      [
        { startMs: 0, endMs: 1500 },
        { startMs: null, endMs: null, timingCleared: true },
      ],
      { hasAudio: true, durationMs: 8000 },
    );
    expect(result[1]).toMatchObject({ resolvedStartMs: null, startOrigin: null });
  });

  it('defaults the first start to zero only when audio is present', () => {
    const segments = [
      { startMs: null, endMs: null },
      { startMs: 1800, endMs: 2500 },
    ];

    expect(resolveSegmentStarts(segments, { hasAudio: true, durationMs: 5000 })).toMatchObject([
      { resolvedStartMs: 0, startOrigin: 'zero' },
      { resolvedStartMs: 1800, startOrigin: 'explicit' },
    ]);
    expect(resolveSegmentStarts(segments, { hasAudio: false, durationMs: 5000 })).toMatchObject([
      { resolvedStartMs: null, startOrigin: null },
      { resolvedStartMs: 1800, startOrigin: 'explicit' },
    ]);
  });

  it('derives starts from the immediately previous end and follows later edits', () => {
    const segments = [
      { startMs: null, endMs: 1000 },
      { startMs: null, endMs: 2000 },
      { startMs: null, endMs: null },
    ];
    const initial = resolveSegmentStarts(segments, { hasAudio: true, durationMs: 8000 });

    expect(
      initial.map(({ resolvedStartMs, startOrigin }) => [resolvedStartMs, startOrigin]),
    ).toEqual([
      [0, 'zero'],
      [1000, 'previous'],
      [2000, 'previous'],
    ]);

    const changed = resolveSegmentStarts([{ ...segments[0], endMs: 1400 }, ...segments.slice(1)], {
      hasAudio: true,
      durationMs: 8000,
    });
    expect(changed[1]).toMatchObject({ resolvedStartMs: 1400, startOrigin: 'previous' });
    expect(changed[2]).toMatchObject({ resolvedStartMs: 2000, startOrigin: 'previous' });
    expect(segments[1]?.startMs).toBeNull();
  });

  it('preserves an explicit start even when it disagrees with the previous end', () => {
    const resolved = resolveSegmentStarts(
      [
        { startMs: 0, endMs: 1200 },
        { startMs: 1700, endMs: 2400 },
      ],
      { hasAudio: true, durationMs: 5000 },
    );

    expect(resolved[1]).toMatchObject({ resolvedStartMs: 1700, startOrigin: 'explicit' });
  });

  it('does not skip an immediately previous segment with an unknown end', () => {
    const resolved = resolveSegmentStarts(
      [
        { startMs: null, endMs: 3000 },
        { startMs: null, endMs: null },
        { startMs: null, endMs: 7000 },
      ],
      { hasAudio: true, durationMs: 8000 },
    );

    expect(resolved[1]).toMatchObject({ resolvedStartMs: 3000, startOrigin: 'previous' });
    expect(resolved[2]).toMatchObject({ resolvedStartMs: null, startOrigin: null });
  });

  it('uses an immediate previous end even when that cue has no resolved start', () => {
    const resolved = resolveSegmentStarts(
      [
        { startMs: null, endMs: null },
        { startMs: null, endMs: 4200 },
        { startMs: null, endMs: null },
      ],
      { hasAudio: true, durationMs: 8000 },
    );

    expect(resolved[1]).toMatchObject({ resolvedStartMs: null, startOrigin: null });
    expect(resolved[2]).toMatchObject({ resolvedStartMs: 4200, startOrigin: 'previous' });
  });

  it('rejects starts at or after an existing end and starts at or beyond duration', () => {
    const resolved = resolveSegmentStarts(
      [
        { startMs: 0, endMs: 1500 },
        { startMs: null, endMs: 1500 },
      ],
      { hasAudio: true, durationMs: 1500 },
    );

    expect(resolved[1]).toMatchObject({ resolvedStartMs: null, startOrigin: null });

    const durationExceeded = resolveSegmentStarts(
      [
        { startMs: 0, endMs: 1600 },
        { startMs: null, endMs: null },
      ],
      { hasAudio: true, durationMs: 1500 },
    );
    expect(durationExceeded[1]).toMatchObject({ resolvedStartMs: null, startOrigin: null });
  });

  it('rejects a previous end that is invalid or outside the known audio duration', () => {
    const resolved = resolveSegmentStarts(
      [
        { startMs: 2000, endMs: 1500 },
        { startMs: null, endMs: null },
      ],
      { hasAudio: true, durationMs: 5000 },
    );
    expect(resolved[1]).toMatchObject({ resolvedStartMs: null, startOrigin: null });

    const outsideAudio = resolveSegmentStarts(
      [
        { startMs: 0, endMs: 6000 },
        { startMs: null, endMs: null },
      ],
      { hasAudio: true, durationMs: 5000 },
    );
    expect(outsideAudio[1]).toMatchObject({ resolvedStartMs: null, startOrigin: null });
  });
});
