import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NewSegmentInput, SubtitleOcrTaskInput } from '@listening/contracts';
import {
  createDefaultTextParser,
  type AcousticAlignmentInput,
  type AcousticAlignerPort,
  type AudioTextAlignmentResult,
} from '@listening/materials';
import { createRuntime, type Runtime, type StoredMedia } from '@listening/runtime';
import { alignSubtitleOcr, type AlignSubtitleOcrInput } from './subtitle-ocr-alignment.js';

const mocks = vi.hoisted(() => ({ clipAudio: vi.fn() }));

vi.mock('@listening/runtime', async (importActual) => {
  const actual = await importActual<typeof import('@listening/runtime')>();
  return { ...actual, clipAudio: mocks.clipAudio };
});

const tempDirs: string[] = [];
const runtimes: Runtime[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) runtime.store.close();
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  vi.clearAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function media(): StoredMedia {
  return {
    id: 'subtitle-audio',
    filename: 'audio.mp3',
    originalName: 'audio.mp3',
    mimeType: 'audio/mpeg',
    durationMs: 10_000,
    size: 1,
    sha256: 'a'.repeat(64),
    createdAt: new Date(0).toISOString(),
  };
}

function taskInput(): SubtitleOcrTaskInput {
  return {
    materialId: 'material',
    baseRevisionId: null,
    region: { top: 0, bottom: 1, left: 0, right: 1 },
    lineFilter: 'all',
    sampleFps: 2,
    rangeStartMs: 0,
    rangeEndMs: 1000,
    segmentation: 'cue',
    timing: 'align',
    chineseAsTranslation: true,
  };
}

function newSegments(): NewSegmentInput[] {
  return [
    {
      text: 'Hello.',
      textStartOffset: 0,
      textEndOffset: 6,
      timeStartMs: 0,
      timeEndMs: 1000,
    },
  ];
}

function alignmentResult(input: AcousticAlignmentInput): AudioTextAlignmentResult {
  const source = input.document.segments[0];
  if (!source) throw new Error('fixture parser produced no source segment');
  return {
    schemaVersion: 1,
    documentId: input.document.id,
    status: 'aligned',
    segments: [
      {
        segmentId: source.id,
        sourceStartOffset: source.startOffset,
        sourceEndOffset: source.endOffset,
        timeStartMs: 0,
        timeEndMs: 1000,
        status: 'aligned',
        confidence: 0.9,
        evidence: [],
      },
    ],
    words: [],
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: 1,
    sourceWordCount: 1,
    timedWordCount: 1,
    confidence: 0.9,
    confidenceBasis: 'provider',
    method: 'acoustic_forced_alignment',
    provider: 'fixture-aligner',
    warnings: [],
  };
}

function testAcoustics(clipPath: string): NonNullable<AlignSubtitleOcrInput['acoustics']> {
  return {
    clip: { path: clipPath, offsetMs: 0 },
    ready: async () => ({ ok: true as const }),
    close: async () => {},
  };
}

async function runAlignmentCase(
  ownership: 'borrowed' | 'local',
  outcome: 'success' | 'failure' | 'cancel',
) {
  const dir = await mkdtemp(join(tmpdir(), 'subtitle-alignment-ownership-'));
  tempDirs.push(dir);
  await mkdir(join(dir, 'tmp'), { recursive: true });
  const storedMedia = media();
  const runtime = await createRuntime(dir);
  runtimes.push(runtime);
  runtime.store.put('media', storedMedia.id, storedMedia);
  const signalController = new AbortController();
  const alignmentStarted = deferred<AbortSignal>();
  let clipPath = join(dir, 'tmp', 'borrowed.wav');
  const acoustics = ownership === 'borrowed' ? testAcoustics(clipPath) : undefined;
  if (acoustics) await writeFile(clipPath, 'borrowed clip');
  if (ownership === 'local') {
    mocks.clipAudio.mockImplementationOnce(
      async (clipDir: string, _media: StoredMedia, startMs: number) => {
        clipPath = join(clipDir, 'tmp', 'fallback.wav');
        await writeFile(clipPath, 'locally-created clip');
        return { path: clipPath, offsetMs: Math.max(0, startMs) };
      },
    );
  }
  const aligner: AcousticAlignerPort = {
    align: vi.fn(async (input: AcousticAlignmentInput) => {
      if (outcome === 'failure') throw new Error('fixture alignment failure');
      if (outcome === 'cancel') {
        const signal = input.signal;
        if (!signal) throw new Error('fixture alignment signal missing');
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          alignmentStarted.resolve(signal);
        });
      }
      return alignmentResult(input);
    }),
  };
  const task = alignSubtitleOcr({
    runtime,
    taskInput: taskInput(),
    mediaId: storedMedia.id,
    durationMs: storedMedia.durationMs,
    startMs: 0,
    endMs: 1000,
    text: 'Hello.',
    segments: newSegments(),
    parser: createDefaultTextParser(),
    aligner,
    acoustics,
    signal: signalController.signal,
    active: () => signalController.signal.throwIfAborted(),
    progress: vi.fn(),
  });

  if (outcome === 'cancel') {
    await alignmentStarted.promise;
    signalController.abort(new Error('fixture alignment cancelled'));
    await expect(task).rejects.toThrow('fixture alignment cancelled');
  } else {
    await task;
  }

  return { runtime, clipPath, aligner };
}

it.each(['success', 'failure', 'cancel'] as const)(
  'does not delete an acoustics-owned borrowed clip on %s',
  async (outcome) => {
    const { clipPath } = await runAlignmentCase('borrowed', outcome);

    await expect(readFile(clipPath, 'utf8')).resolves.toBe('borrowed clip');
    expect(mocks.clipAudio).not.toHaveBeenCalled();
  },
);

it.each(['success', 'failure', 'cancel'] as const)(
  'deletes a locally-created fallback clip on %s',
  async (outcome) => {
    const { clipPath } = await runAlignmentCase('local', outcome);

    await expect(readFile(clipPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(mocks.clipAudio).toHaveBeenCalledOnce();
  },
);
