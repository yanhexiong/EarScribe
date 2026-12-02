import { describe, expect, it } from 'vitest';
import { planTranscriptionChunks } from './transcription-chunks.js';

function expectExactCoreCoverage(
  chunks: ReturnType<typeof planTranscriptionChunks>,
  startMs: number,
  endMs: number,
) {
  expect(chunks[0]?.coreStartMs).toBe(startMs);
  expect(chunks.at(-1)?.coreEndMs).toBe(endMs);
  for (let index = 1; index < chunks.length; index++) {
    expect(chunks[index]!.coreStartMs).toBe(chunks[index - 1]!.coreEndMs);
  }
}

describe('planTranscriptionChunks', () => {
  it('honors an explicit shorter clip limit without losing overlap or core coverage', () => {
    const chunks = planTranscriptionChunks({ startMs: 5000, endMs: 135000, chunkSeconds: 30 });
    expectExactCoreCoverage(chunks, 5000, 135000);
    expect(chunks.length).toBeGreaterThan(4);
    expect(chunks.every((chunk) => chunk.endMs - chunk.startMs <= 30000)).toBe(true);
    expect(() => planTranscriptionChunks({ startMs: 0, endMs: 60000, chunkSeconds: 10 })).toThrow(
      '30至120',
    );
  });
  it('keeps a short recording in one clip without adding artificial context', () => {
    const chunks = planTranscriptionChunks({ startMs: 0, endMs: 48_000 });
    expect(chunks).toEqual([
      {
        index: 0,
        coreStartMs: 0,
        coreEndMs: 48_000,
        startMs: 0,
        endMs: 48_000,
        boundaryAfter: null,
      },
    ]);
  });

  it('uses fixed boundaries with five seconds of overlap and covers every core interval once', () => {
    const chunks = planTranscriptionChunks({ startMs: 0, endMs: 350_000 });
    expect(chunks).toHaveLength(4);
    expect(chunks.map(({ coreStartMs, coreEndMs }) => [coreStartMs, coreEndMs])).toEqual([
      [0, 110_000],
      [110_000, 220_000],
      [220_000, 330_000],
      [330_000, 350_000],
    ]);
    expect(chunks.slice(0, 3).map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 115_000],
      [105_000, 225_000],
      [215_000, 335_000],
    ]);
    expectExactCoreCoverage(chunks, 0, 350_000);
    expect(chunks.every((chunk) => chunk.endMs - chunk.startMs <= 120_000)).toBe(true);
  });

  it('chooses the latest pause midpoint in the 15 second window before each target', () => {
    const chunks = planTranscriptionChunks({
      startMs: 0,
      endMs: 250_000,
      pauses: [
        { startMs: 98_000, endMs: 102_000 },
        { startMs: 104_000, endMs: 106_000 },
      ],
    });
    expect(chunks[0]?.coreEndMs).toBe(105_000);
    expect(chunks[0]?.boundaryAfter).toEqual({
      atMs: 105_000,
      kind: 'pause',
      pause: { startMs: 104_000, endMs: 106_000 },
    });
    expect(chunks[0]?.endMs).toBe(110_000);
    expectExactCoreCoverage(chunks, 0, 250_000);
    expect(chunks.every((chunk) => chunk.endMs - chunk.startMs <= 120_000)).toBe(true);
  });

  it('falls back to fixed-duration boundaries when no pause is available near the target', () => {
    const chunks = planTranscriptionChunks({
      startMs: 0,
      endMs: 240_000,
      pauses: [{ startMs: 30_000, endMs: 40_000 }],
    });
    expect(chunks[0]?.coreEndMs).toBe(110_000);
    expect(chunks[0]?.boundaryAfter).toEqual({ atMs: 110_000, kind: 'duration' });
    expectExactCoreCoverage(chunks, 0, 240_000);
  });

  it('preserves absolute timestamps when the requested range starts after zero', () => {
    const chunks = planTranscriptionChunks({
      startMs: 250_000,
      endMs: 500_000,
      pauses: [{ startMs: 358_000, endMs: 362_000 }],
    });
    expect(chunks[0]).toMatchObject({
      coreStartMs: 250_000,
      coreEndMs: 360_000,
      startMs: 250_000,
      endMs: 365_000,
      boundaryAfter: { atMs: 360_000, kind: 'pause' },
    });
    expect(chunks[1]).toMatchObject({
      coreStartMs: 360_000,
      coreEndMs: 470_000,
      startMs: 355_000,
      endMs: 475_000,
    });
    expect(chunks[2]).toMatchObject({
      coreStartMs: 470_000,
      coreEndMs: 500_000,
      startMs: 465_000,
      endMs: 500_000,
    });
    expectExactCoreCoverage(chunks, 250_000, 500_000);
    expect(chunks.every((chunk) => chunk.startMs >= 250_000 && chunk.endMs <= 500_000)).toBe(true);
  });

  it('absorbs a short tail when the combined final clip still fits the 120 second limit', () => {
    const chunks = planTranscriptionChunks({ startMs: 0, endMs: 225_000 });
    expect(chunks).toHaveLength(2);
    expect(chunks[1]).toMatchObject({
      coreStartMs: 110_000,
      coreEndMs: 225_000,
      startMs: 105_000,
      endMs: 225_000,
    });
    expect(chunks.every((chunk) => chunk.endMs - chunk.startMs <= 120_000)).toBe(true);
    expectExactCoreCoverage(chunks, 0, 225_000);
  });

  it('rejects invalid audio ranges', () => {
    expect(() => planTranscriptionChunks({ startMs: -1, endMs: 100 })).toThrow();
    expect(() => planTranscriptionChunks({ startMs: 20, endMs: 20 })).toThrow();
    expect(() => planTranscriptionChunks({ startMs: 0.5, endMs: 100 })).toThrow();
  });
});
