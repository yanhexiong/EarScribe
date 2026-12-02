import { expect, it } from 'vitest';
import { mkdtemp, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  decodeSpeechRegions,
  ensureSpeechOnsetModel,
  markEarlySpeechOnsets,
  applySpeechOnsetReview,
} from './speech-onset-review.js';
import type { AudioTextAlignmentResult } from './types.js';
it('marks independent early onsets without changing timestamps or existing review reasons', () => {
  const segments = [100, 101, 200, 201].map((timeStartMs) => ({
    timeStartMs,
    timeEndMs: 500,
    evidence: ['existing'],
  }));
  const result = { segments } as unknown as AudioTextAlignmentResult;
  markEarlySpeechOnsets(result, [{ startMs: 0, endMs: 600 }]);
  expect(segments.map((s) => s.timeStartMs)).toEqual([100, 101, 200, 201]);
  expect(segments.map((s) => s.evidence.includes('speech_onset_precedes_ctc'))).toEqual([
    false,
    true,
    true,
    false,
  ]);
  markEarlySpeechOnsets(result, [{ startMs: 0, endMs: 600 }]);
  expect(segments[1]!.evidence).toHaveLength(3);
  expect(() => markEarlySpeechOnsets(result, [{ startMs: NaN, endMs: 10 }])).toThrow('Invalid');
});
it('rejects malformed VAD subprocess regions before adding review signals', () => {
  expect(decodeSpeechRegions([{ startMs: 0, endMs: 100 }])).toEqual([{ startMs: 0, endMs: 100 }]);
  expect(decodeSpeechRegions([{ startMs: 0, endMs: Number.NaN }])).toBeUndefined();
  expect(decodeSpeechRegions([null])).toBeUndefined();
  expect(decodeSpeechRegions({ regions: [] })).toBeUndefined();
});
it('keeps CTC boundaries when VAD returns malformed regions', () => {
  const result = {
    warnings: [],
    segments: [{ timeStartMs: 1200, timeEndMs: 2400, evidence: ['ctc'] }],
  } as unknown as AudioTextAlignmentResult;
  applySpeechOnsetReview(result, [null], 0, 'VAD result invalid');
  expect(result.segments[0]).toMatchObject({ timeStartMs: 1200, timeEndMs: 2400 });
  expect(result.warnings).toEqual([
    expect.objectContaining({ code: 'speech_onset_review_unavailable' }),
  ]);
});
it('verifies an atomic small model download and rejects corruption/cancellation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vad-model-'));
  const bytes = Buffer.from('model fixture');
  const digest = createHash('sha256').update(bytes).digest('hex');
  try {
    await expect(
      ensureSpeechOnsetModel(dir, {
        fetch: async () => new Response(bytes),
        digest: '0'.repeat(64),
      }),
    ).rejects.toThrow('SHA256');
    expect(await readdir(dir)).toEqual([]);
    const abort = new AbortController();
    abort.abort();
    await expect(ensureSpeechOnsetModel(dir, {}, abort.signal)).rejects.toThrow();
    const path = await ensureSpeechOnsetModel(dir, {
      fetch: async () => new Response(bytes),
      digest,
    });
    expect(await readFile(path)).toEqual(bytes);
    await writeFile(path, 'bad');
    await expect(ensureSpeechOnsetModel(dir, { digest })).rejects.toThrow('SHA256');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('maps VAD clip-relative endpoints back to original audio time', () => {
  const result = {
    segments: [{ timeStartMs: 5150, timeEndMs: 5600, evidence: [] }],
  } as unknown as AudioTextAlignmentResult;
  markEarlySpeechOnsets(result, [{ startMs: 0, endMs: 600 }], 5000);
  expect(result.segments[0]!.evidence).toContain('speech_onset_precedes_ctc');
  expect(result.segments[0]!.timeStartMs).toBe(5150);
});
it('removes an interrupted download without publishing a partial model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vad-cancel-'));
  const controller = new AbortController();
  try {
    await expect(
      ensureSpeechOnsetModel(
        dir,
        { fetch: async () => new Response(new Uint8Array([1, 2, 3])) },
        controller.signal,
        () => controller.abort(),
      ),
    ).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
