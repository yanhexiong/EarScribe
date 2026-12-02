import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createTaskSubtitleOcrEngine,
  prepareSubtitleAcoustics,
} from './subtitle-acoustic-preparation.js';
import type { AcousticAlignerPort, AcousticAlignmentPreparationInput } from '@listening/materials';
import { ctcAudioCachePath } from '@listening/materials';
import type { Runtime, StoredMedia, SubtitleOcrEngine } from '@listening/runtime';

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  availableParallelism: () => 8,
}));

afterEach(() => vi.unstubAllEnvs());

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

it('keeps full-range OCR emissions PCM cached and clips partial ranges once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subtitle-ctc-cache-'));
  await mkdir(join(dir, 'tmp'), { recursive: true });
  const media: StoredMedia = {
    id: 'media-ocr',
    filename: 'audio.mp3',
    originalName: 'audio.mp3',
    mimeType: 'audio/mpeg',
    durationMs: 10_000,
    size: 10,
    sha256: 'e'.repeat(64),
    createdAt: new Date(0).toISOString(),
  };
  const runtime = {
    dir,
    store: { get: () => media },
  } as unknown as Runtime;
  const generated: string[] = [];
  let emissionsSignal: AbortSignal | undefined;
  const prepareEmissions = vi.fn(async (input: AcousticAlignmentPreparationInput) => {
    emissionsSignal = input.signal;
  });
  const clipAudio = vi.fn(async (_dir, _media, startMs: number, endMs: number) => {
    const path = join(dir, 'tmp', `clip-${generated.length}.wav`);
    generated.push(path);
    await writeFile(path, startMs === 0 && endMs === media.durationMs ? pcmHeader() : 'partial');
    return { path, offsetMs: startMs };
  });
  const aligner: AcousticAlignerPort = {
    align: vi.fn(),
    prepareEmissions,
  };
  const engine: SubtitleOcrEngine = {
    name: 'local',
    framePipelineCpu: {
      totalBudget: 4,
      decodeThreads: 1,
      ocrBudget: 2,
      workers: 1,
      intraThreads: 2,
    },
    recognize: async () => [],
  };
  try {
    const full = await prepareSubtitleAcoustics(
      runtime,
      { materialId: 'material', mediaId: media.id, start: 0, end: media.durationMs },
      engine,
      aligner,
      new AbortController().signal,
      clipAudio,
    );
    if (!full) throw new Error('full-range preparation was not started');
    await full.ready();
    expect(prepareEmissions).toHaveBeenCalledOnce();
    const cachePath = ctcAudioCachePath(dir, media.id, media.sha256);
    expect(full.clip).toEqual({ path: cachePath, offsetMs: 0 });
    await full.close();
    expect(emissionsSignal?.aborted).toBe(true);
    await expect(readFile(cachePath)).resolves.toEqual(pcmHeader());
    expect(clipAudio).toHaveBeenCalledTimes(1);

    const partial = await prepareSubtitleAcoustics(
      runtime,
      { materialId: 'material', mediaId: media.id, start: 5000, end: 7000 },
      engine,
      aligner,
      new AbortController().signal,
      clipAudio,
    );
    if (!partial) throw new Error('partial preparation was not started');
    expect(clipAudio).toHaveBeenCalledTimes(2);
    expect(clipAudio).toHaveBeenLastCalledWith(dir, media, 4000, 8000, 'wav', expect.anything());
    await partial.close();
    await expect(readFile(cachePath)).resolves.toEqual(pcmHeader());
    await expect(readFile(generated[1]!)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['failure', 'cancel'] as const)(
  'drains failed or cancelled OCR emissions and removes its temporary clip (%s)',
  async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), 'subtitle-ctc-close-'));
    const clipPath = join(dir, 'tmp', 'partial.wav');
    await mkdir(join(dir, 'tmp'), { recursive: true });
    const media: StoredMedia = {
      id: 'media-ocr',
      filename: 'audio.mp3',
      originalName: 'audio.mp3',
      mimeType: 'audio/mpeg',
      durationMs: 10_000,
      size: 10,
      sha256: 'e'.repeat(64),
      createdAt: new Date(0).toISOString(),
    };
    const runtime = {
      dir,
      store: { get: () => media },
    } as unknown as Runtime;
    const clipAudio = vi.fn(async () => {
      await writeFile(clipPath, 'temporary PCM');
      return { path: clipPath, offsetMs: 0 };
    });
    const jobSignal = new AbortController();
    let emissionsSignal: AbortSignal | undefined;
    let emissionsSettled = false;
    const failure = new Error('fixture emissions failure');
    const prepareEmissions = vi.fn((input: AcousticAlignmentPreparationInput) => {
      const signal = input.signal;
      if (!signal) throw new Error('OCR emissions preparation requires an abort signal');
      emissionsSignal = signal;
      if (mode === 'failure')
        return Promise.reject(failure).finally(() => {
          emissionsSettled = true;
        });
      return new Promise<void>((_resolve, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            emissionsSettled = true;
            reject(signal.reason);
          },
          { once: true },
        ),
      );
    });
    const aligner: AcousticAlignerPort = {
      align: vi.fn(),
      prepareEmissions,
    };
    const engine: SubtitleOcrEngine = {
      name: 'local',
      framePipelineCpu: {
        totalBudget: 4,
        decodeThreads: 1,
        ocrBudget: 2,
        workers: 1,
        intraThreads: 2,
      },
      recognize: async () => [],
    };

    try {
      const preparation = await prepareSubtitleAcoustics(
        runtime,
        { materialId: 'material', mediaId: media.id, start: 1000, end: 3000 },
        engine,
        aligner,
        jobSignal.signal,
        clipAudio,
      );
      if (!preparation) throw new Error('OCR acoustic preparation was not started');
      const ready = preparation.ready();
      if (mode === 'failure')
        await expect(ready).resolves.toMatchObject({ ok: false, error: failure });
      else {
        jobSignal.abort(new Error('fixture job cancelled'));
        await expect(ready).rejects.toBe(jobSignal.signal.reason);
      }

      await preparation.close();

      expect(prepareEmissions).toHaveBeenCalledOnce();
      expect(emissionsSignal?.aborted).toBe(true);
      expect(emissionsSettled).toBe(true);
      await expect(readFile(clipPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.each([3, 4, 8])('reserves one acoustic core within a %i core OCR task budget', (budget) => {
  vi.stubEnv('LISTENING_OCR_CPU_THREADS', String(budget));
  vi.stubEnv('LISTENING_OCR_WORKERS', '4');
  const aligner: AcousticAlignerPort = { align: vi.fn(), prepareEmissions: vi.fn() };
  const engine = createTaskSubtitleOcrEngine(
    '/unused',
    {
      materialId: 'material',
      baseRevisionId: null,
      engine: 'local_bilingual',
      region: { top: 0.72, bottom: 1, left: 0, right: 1 },
      lineFilter: 'english',
      sampleFps: 4,
      rangeStartMs: null,
      rangeEndMs: null,
      segmentation: 'sentence',
      timing: 'align',
      chineseAsTranslation: true,
    },
    aligner,
  );
  try {
    const layout = engine.framePipelineCpu;
    expect(layout).toBeDefined();
    expect(layout!.decodeThreads + layout!.ocrBudget + 1).toBe(budget);
    expect(layout!.workers * layout!.intraThreads).toBeLessThanOrEqual(layout!.ocrBudget);
    expect(layout!.workers).toBeGreaterThan(0);
  } finally {
    engine.close?.();
  }
});
