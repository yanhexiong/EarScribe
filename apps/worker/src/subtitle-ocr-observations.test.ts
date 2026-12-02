import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import { createRuntimeForTest } from '../../../tests/helpers/derived-data.js';
import { collectCropWordObservations } from './subtitle-ocr-observations.js';

let runtime: Awaited<ReturnType<typeof createRuntimeForTest>> | undefined;
let temporaryDirectory: string | undefined;

afterEach(async () => {
  if (runtime) {
    runtime.store.close();
    await rm(runtime.dir, { recursive: true, force: true });
    runtime = undefined;
  }
  if (temporaryDirectory) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    temporaryDirectory = undefined;
  }
});

it('selects word-box observations from raw OCR frames and supplements against reference frames', async () => {
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'subtitle-ocr-observations-'));
  runtime = await createRuntimeForTest(
    await mkdtemp(join(tmpdir(), 'subtitle-ocr-observation-runtime-')),
  );
  const imageDirectory = join(temporaryDirectory, 'keyframes');
  await mkdir(imageDirectory, { recursive: true });
  const cachedImage = join(imageDirectory, 'fixture-0.jpg');
  await writeFile(cachedImage, Buffer.from('cached frame'));
  const material = runtime.app.createMaterial({ title: 'fixture' }).material;
  runtime.jobs.enqueue('subtitle_ocr', {
    materialId: material.id,
    baseRevisionId: null,
    region: { left: 0, right: 1, top: 0.72, bottom: 1 },
    lineFilter: 'english',
    sampleFps: 4,
    rangeStartMs: null,
    rangeEndMs: null,
    segmentation: 'cue',
    timing: 'subtitle',
    chineseAsTranslation: false,
  });
  const job = runtime.jobs.claim()!;
  const rawFrame: SubtitleOcrPreviewFrame = {
    atMs: 0,
    recognitionAtMs: 0,
    cropUrl: null,
    lines: [
      {
        text: 'decent graphics card is here.',
        confidence: 0.99,
        language: 'en',
        kept: true,
        bounds: { left: 50, right: 470, top: 0, bottom: 40 },
      },
      {
        text: 'example.com/docs',
        confidence: 0.95,
        language: 'en',
        kept: true,
        bounds: { left: 0, right: 25, top: 20, bottom: 38 },
      },
    ],
  };
  const words = 'a decent graphics card is here.'.split(' ').map((text, index) => ({
    text,
    confidence: 0.99,
    bounds: { left: 30 + 50 * index, right: 45 + 50 * index, top: 2, bottom: 35 },
  }));
  const recognizeCropWords = vi.fn(async () => words);
  const engine = {
    name: 'fixture',
    adaptiveObservations: true,
    recognize: async () => [],
    recognizeCropWords,
  };
  const cues = [
    {
      text: 'decent graphics card is here.',
      translation: '',
      startMs: 0,
      endMs: 1000,
      confidence: 1,
    },
  ];
  const frameStage = {
    frames: [rawFrame],
    keyframePlan: {
      version: 'fixture',
      entries: [{ atMs: 0, startIndex: 0, endIndex: 1, filename: cachedImage }],
      frameCount: 1,
      extractionMs: 0,
      selectionMs: 0,
    },
  };

  const result = await collectCropWordObservations({
    runtime,
    job,
    engine,
    taskInput: {
      materialId: material.id,
      baseRevisionId: null,
      region: { left: 0, right: 1, top: 0.72, bottom: 1 },
      lineFilter: 'english',
      sampleFps: 4,
      rangeStartMs: null,
      rangeEndMs: null,
      segmentation: 'cue',
      timing: 'subtitle',
      chineseAsTranslation: false,
    },
    materialId: material.id,
    startMs: 0,
    endMs: 1000,
    stepMs: 250,
    signal: new AbortController().signal,
    active: () => {},
    progress: () => {},
    frameStage,
    cues,
    referenceFrames: [],
  });

  expect(recognizeCropWords).toHaveBeenCalledOnce();
  expect(result.cues).toEqual(cues);
  expect(result.warnings).toEqual([]);
  expect(runtime.jobs.getCheckpoint(job.id, 'ocr-crop-words-v2-fixture-0')).toEqual(words);
});
