import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultTextParser } from '@listening/materials';
import type { AcousticAlignmentInput, AudioTextAlignmentResult } from '@listening/materials';
import type { StoredMedia } from '@listening/runtime';
import { runJobAcousticAlignment } from './job-acoustic-alignment.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function pcmHeader() {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  return header;
}

it('passes partial CTC work the absolute feature range with 200 ms of context', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'job-ctc-align-'));
  dirs.push(dataDir);
  const media: StoredMedia = {
    id: 'media-range',
    originalName: 'audio.mp3',
    filename: 'audio.mp3',
    mimeType: 'audio/mpeg',
    durationMs: 10_000,
    size: 12,
    sha256: 'c'.repeat(64),
    createdAt: new Date(0).toISOString(),
  };
  const calls: Array<{ startMs: number; endMs: number }> = [];
  const clipAudio = vi.fn(async (_dir, _media, startMs: number, endMs: number) => {
    calls.push({ startMs, endMs });
    const path = join(dataDir, `clip-${calls.length}.wav`);
    await writeFile(path, calls.length === 1 ? pcmHeader() : 'partial clip');
    return { path, offsetMs: startMs };
  });
  const document = await createDefaultTextParser().parse({ format: 'text', content: 'Hello.' });
  let request: AcousticAlignmentInput | undefined;
  const aligned: AudioTextAlignmentResult = {
    schemaVersion: 1,
    documentId: document.id,
    status: 'needs_review',
    segments: [],
    words: [],
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: 0,
    sourceWordCount: 0,
    timedWordCount: 0,
    confidence: null,
    confidenceBasis: 'provider',
    method: 'unlocated',
    provider: null,
    warnings: [],
  };
  const aligner = {
    async prepareEmissions() {},
    async align(input: AcousticAlignmentInput): Promise<AudioTextAlignmentResult> {
      request = input;
      return aligned;
    },
  };
  await runJobAcousticAlignment({
    dataDir,
    jobId: 'job-1',
    jobs: { assertActive() {} },
    media,
    startMs: 1000,
    endMs: 3000,
    document,
    aligner,
    clipAudio,
    onStage() {},
  });

  expect(calls).toEqual([
    { startMs: 0, endMs: media.durationMs },
    { startMs: 800, endMs: 3200 },
  ]);
  if (!request) throw new Error('alignment adapter was not called');
  expect(request).toMatchObject({
    emissionRangeMs: { startMs: 800, endMs: 3200 },
    audio: { originalOffsetMs: 800 },
  });
  expect(request.emissionsAudioPath).toContain(join('ctc-emissions', 'audio'));
  await expect(readFile(request.audioPath)).rejects.toMatchObject({ code: 'ENOENT' });
});
