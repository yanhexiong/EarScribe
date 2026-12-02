import jpeg from 'jpeg-js';
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  previewSubtitleOcr,
  videoFrameBatch,
  videoDirectory,
  readSubtitleOcrPerformance,
  saveSubtitleOcrPerformance,
  subtitleTaskSchema,
  localInferenceBusy,
  type Runtime,
} from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { subtitleOcr } from './subtitle-ocr.js';
import { runSubtitleOcrTask } from './subtitle-ocr-task.js';
import { prepareSubtitleKeyframes } from './subtitle-keyframe-plan.js';
import { defaultAdapters } from './runner.js';
import { createJobContext } from './job-context.js';
import type { TaskProgressStep } from '@listening/contracts';
const runtimeMocks = vi.hoisted(() => ({ videoFrameBatch: vi.fn() }));
vi.mock('@listening/runtime', async (original) => ({
  ...(await original<object>()),
  previewSubtitleOcr: vi.fn(),
  videoFrameBatch: runtimeMocks.videoFrameBatch,
  clipAudio: vi.fn(async (dir: string, _media: unknown, startMs: number) => ({
    path: join(dir, 'tmp', 'fixture-audio.wav'),
    offsetMs: startMs,
  })),
}));
let runtime: Runtime;
afterEach(async () => {
  vi.clearAllMocks();
  if (runtime) {
    runtime.store.close();
    await rm(runtime.dir, { recursive: true, force: true });
  }
});
async function setup(durationMs = 6000) {
  runtime = await createRuntime(await mkdtemp(join(tmpdir(), 'subtitle-concurrency-')));
  const material = runtime.app.createMaterial({
    title: 'fixture',
    mediaId: 'fixture',
    durationMs,
  }).material;
  await mkdir(videoDirectory(runtime, material.id), { recursive: true });
  await writeFile(join(videoDirectory(runtime, material.id), 'fixture.mp4'), 'unused');
  runtime.store.put('videoSources', material.id, {
    materialId: material.id,
    sourceUrl: null,
    filename: 'fixture.mp4',
    durationMs,
    width: 100,
    height: 100,
  });
  runtime.jobs.enqueue('subtitle_ocr', {
    materialId: material.id,
    baseRevisionId: null,
    region: { left: 0, right: 1, top: 0, bottom: 1 },
    lineFilter: 'english',
    sampleFps: 4,
    rangeStartMs: null,
    rangeEndMs: null,
    segmentation: 'cue',
    timing: 'subtitle',
    chineseAsTranslation: false,
  });
  const job = runtime.jobs.claim()!;
  const adapters = defaultAdapters(runtime.dir);
  const engine = {
    name: 'mock-batches',
    cleanupLocalText: false,
    adaptiveObservations: false,
    streamKeyframes: false as boolean,
    onPlan: undefined as
      | ((plan: { sampledFrames: number; selectedFrames: number; baseRequests: number }) => void)
      | undefined,
    keyframeThreshold: undefined as number | undefined,
    keyframeMaxReuseMs: undefined as number | undefined,
    frameBatchSize: undefined as number | undefined,
    batchConcurrency: 2 as 1 | 2,
    recognize: vi.fn(),
    close: vi.fn(),
  };
  return {
    job,
    engine,
    run: (progress: Parameters<typeof subtitleOcr>[5] = () => {}) =>
      subtitleOcr(runtime, job, engine, adapters.parser, adapters.acousticAligner, progress),
  };
}

it('preserves OCR progress keys, labels, frame units, and releases the local CPU slot', async () => {
  const { job, engine } = await setup();
  engine.cleanupLocalText = true;
  const shutdown = vi.fn();
  Object.assign(engine, { shutdown });
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_runtime, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'This sentence has enough words for review.',
          confidence: 0.99,
          language: 'en',
          kept: true,
        },
      ],
    })),
  }));
  const adapters = defaultAdapters(runtime.dir);
  const steps = new Map<string, { label: string; patch?: Partial<TaskProgressStep> }>();
  const context = createJobContext(runtime, adapters, job, {
    stopRequested: () => false,
    checkpoint: vi.fn(),
    progress: (key, label, patch) => steps.set(key, { label, patch }),
    finishStep: vi.fn(),
    finishCurrentProgress: vi.fn(),
    external: async (_step, operation) => operation(),
    onSuccess: vi.fn(),
  });

  await runSubtitleOcrTask(
    runtime,
    job,
    engine,
    adapters.parser,
    adapters.acousticAligner,
    context.authoringProgress(),
  );

  expect([...steps].map(([key, { label }]) => [key, label])).toEqual([
    ['frames', '取帧与识别字幕'],
    ['merge', '合并字幕条与句子'],
    ['spelling', '检查英文拼写与单词粘连'],
    ['save', '保存新的待校对修订'],
  ]);
  expect(steps.get('frames')?.patch).toMatchObject({
    completedUnits: 24,
    totalUnits: 24,
    unitLabel: '帧',
  });
  expect(localInferenceBusy(runtime)).toBe(false);
  expect(shutdown).toHaveBeenCalledOnce();
});

it('cancels keyframe extraction in flight, closes the engine, and leaves no frame files', async () => {
  const { job, engine } = await setup(20_000);
  engine.cleanupLocalText = true;
  engine.keyframeThreshold = 0.03;
  let extractionAborted = false;
  vi.mocked(videoFrameBatch).mockImplementation(
    async (_runtime, _id, _times, _width, _region, signal) =>
      new Promise((_, reject) =>
        signal!.addEventListener(
          'abort',
          () => {
            extractionAborted = true;
            reject(signal!.reason);
          },
          { once: true },
        ),
      ),
  );
  const adapters = defaultAdapters(runtime.dir);
  const progress: Array<[string, string, number | undefined, number | undefined]> = [];
  const task = runSubtitleOcrTask(
    runtime,
    job,
    engine,
    adapters.parser,
    adapters.acousticAligner,
    (key, label, _detail, completed, total) => progress.push([key, label, completed, total]),
  ).then(
    () => null,
    (error) => error,
  );
  await vi.waitFor(() => expect(videoFrameBatch).toHaveBeenCalledOnce());
  runtime.jobs.cancel(job.id);

  expect(await task).toBeInstanceOf(Error);
  expect(extractionAborted).toBe(true);
  expect(progress).toEqual([['keyframes', '检测字幕变化', 0, 80]]);
  expect(engine.close).toHaveBeenCalled();
  expect(localInferenceBusy(runtime)).toBe(false);
  expect(
    Object.keys(runtime.jobs.get(job.id)!.checkpoints).some((key) =>
      key.startsWith('ocrKeyframePlan-'),
    ),
  ).toBe(false);
  expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(0);
  await expect(readdir(join(runtime.dir, 'tmp', `subtitle-keyframes-${job.id}`))).resolves.toEqual(
    [],
  );
});

it('persists separate editor and shared playback ranges for touching aligned sentences', async () => {
  const { job, engine } = await setup();
  job.input.timing = 'align';
  runtime.store.put('media', 'fixture', {
    id: 'fixture',
    originalName: 'unused.wav',
    mimeType: 'audio/wav',
    size: 0,
    sha256: '0'.repeat(64),
    createdAt: '2026-10-30T00:00:00.000Z',
    filename: 'unused.wav',
    durationMs: 6000,
  });
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: atMs < 3000 ? 'First sentence.' : 'Second sentence.',
          confidence: 1,
          language: 'en' as const,
          kept: true,
        },
      ],
    })),
  }));
  const adapters = defaultAdapters(runtime.dir);
  const result = await subtitleOcr(
    runtime,
    job,
    engine,
    adapters.parser,
    {
      align: async (input) =>
        adapters.aligner
          .align({
            ...input,
            document: {
              ...input.document,
              segments: input.document.segments.map((s, i) => ({
                ...s,
                timeStartMs: i === 0 ? 20 : 3000,
                timeEndMs: i === 0 ? 3000 : 5900,
              })),
            },
          })
          .then((result) => {
            result.provider = 'wav2vec2-base-960h-onnx-int8-v1';
            result.modelSha256 = 'c9567efbe9c1b350c00a89a4cc9afa8456e83f0a632847ac176db66d8dee9a4a';
            expect(engine.close).toHaveBeenCalled();
            result.segments[0]!.evidence.push('listening_review_recommended');
            result.segments[0]!.confidence = 0.005;
            return result;
          }),
    },
    () => {},
  );
  const saved = runtime.store
    .readFullSnapshot()
    .segments.filter((s) => s.revisionId === result.revisionId);
  expect(result.alignmentModelSha256).toBe(
    'c9567efbe9c1b350c00a89a4cc9afa8456e83f0a632847ac176db66d8dee9a4a',
  );
  expect(saved).toHaveLength(2);
  expect(saved[0]).toMatchObject({
    timeStartMs: 20,
    timeEndMs: 3000,
    playbackStartMs: 0,
    playbackEndMs: 3120,
    alignmentReview: {
      engine: 'wav2vec2-base-960h-onnx-int8-v1',
      modelSha256: 'c9567efbe9c1b350c00a89a4cc9afa8456e83f0a632847ac176db66d8dee9a4a',
      confidence: 0.005,
      needsListeningReview: true,
    },
  });
  expect(saved[1]).toMatchObject({
    timeStartMs: 3000,
    timeEndMs: 5900,
    playbackStartMs: 2920,
    playbackEndMs: 6000,
  });
});

it('streams finalized local keyframes to OCR in stable batches before decoding the full range', async () => {
  const { job, engine, run } = await setup(20_000);
  engine.keyframeThreshold = 0.03;
  engine.frameBatchSize = 4;
  engine.streamKeyframes = true;
  engine.onPlan = vi.fn(() => expect(previewSubtitleOcr).toHaveBeenCalledTimes(20));
  const dark = jpeg.encode({ width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) }, 90).data;
  const light = jpeg.encode(
    { width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4, 255) },
    90,
  ).data;
  let extractionCalls = 0;
  const extractionCallsAtOcr: number[] = [];
  const streamProgress: number[] = [];
  const streamProgressSteps: string[] = [];
  vi.mocked(videoFrameBatch).mockImplementation(async (_runtime, _id, times) => {
    extractionCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 2));
    return times.map((atMs) => (Math.floor(atMs / 250) % 2 ? light : dark));
  });
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_runtime, _id, input) => {
    extractionCallsAtOcr.push(extractionCalls);
    await new Promise((resolve) => setTimeout(resolve, 2));
    return {
      engine: 'fixture',
      warnings: [],
      frames: input.timestampsMs.map((atMs) => ({
        atMs,
        cropUrl: null,
        lines: [
          {
            text: 'A subtitle caption.',
            confidence: 1,
            language: 'en' as const,
            kept: true,
          },
        ],
      })),
    };
  });

  await run((step, _title, _detail, completed) => {
    if (step === 'keyframes' || step === 'frames') streamProgressSteps.push(step);
    if (step === 'frames' && typeof completed === 'number') streamProgress.push(completed);
  });

  expect(extractionCalls).toBe(3);
  expect(extractionCallsAtOcr[0]).toBeLessThan(extractionCalls);
  expect(extractionCallsAtOcr.at(-1)).toBe(3);
  expect(engine.onPlan).toHaveBeenCalledOnce();
  const profile = runtime.jobs.get(job.id)!.checkpoints.ocrPerformance as {
    framePipeline: {
      enabled: boolean;
      queueCapacity: number;
      maxQueued: number;
      pipelineObservedWallMs: number;
    };
  };
  expect(profile.framePipeline).toMatchObject({ enabled: true, queueCapacity: 8 });
  expect(profile.framePipeline.pipelineObservedWallMs).toBeGreaterThan(0);
  expect(profile.framePipeline.maxQueued).toBeLessThanOrEqual(8);
  expect(streamProgress.at(-1)).toBe(80);
  expect(streamProgressSteps.every((step) => step === 'frames')).toBe(true);
  expect(
    streamProgress.every((count, index) => index === 0 || count >= streamProgress[index - 1]!),
  ).toBe(true);
  const frameCheckpoints = Object.entries(runtime.jobs.get(job.id)!.checkpoints)
    .filter(([key]) => key.startsWith('ocr-frames-'))
    .map(([key, value]) => [Number(key.split('-').at(-1)), value] as const)
    .sort((left, right) => left[0] - right[0]);
  expect(frameCheckpoints.map(([offset]) => offset)).toEqual(
    Array.from({ length: 20 }, (_, index) => index * 4),
  );
  expect(frameCheckpoints.flatMap(([, frames]) => frames as unknown[])).toHaveLength(80);
});

it('keeps complete external keyframe planning before any recognition request', async () => {
  const { engine, run } = await setup(20_000);
  engine.keyframeThreshold = 0.03;
  engine.frameBatchSize = 4;
  engine.streamKeyframes = false;
  let extractionCalls = 0;
  vi.mocked(videoFrameBatch).mockImplementation(async (_runtime, _id, times) => {
    extractionCalls += 1;
    return times.map(
      () => jpeg.encode({ width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) }, 90).data,
    );
  });
  engine.onPlan = vi.fn(() => {
    expect(extractionCalls).toBe(3);
    expect(previewSubtitleOcr).not.toHaveBeenCalled();
  });
  const recognitionExtractionCounts: number[] = [];
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_runtime, _id, input) => {
    recognitionExtractionCounts.push(extractionCalls);
    return {
      engine: 'fixture',
      warnings: [],
      frames: input.timestampsMs.map((atMs) => ({
        atMs,
        cropUrl: null,
        lines: [
          { text: 'A complete caption.', confidence: 1, language: 'en' as const, kept: true },
        ],
      })),
    };
  });

  await run();

  expect(engine.onPlan).toHaveBeenCalledOnce();
  expect(recognitionExtractionCounts[0]).toBe(3);
});

it('recognizes 32 local frames in one checkpointable batch while retaining frame timestamps', async () => {
  const { job, engine, run } = await setup();
  engine.frameBatchSize = 32;
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_runtime, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'A complete caption.',
          confidence: 0.99,
          language: 'en' as const,
          kept: true,
        },
      ],
    })),
  }));

  await run();

  expect(previewSubtitleOcr).toHaveBeenCalledTimes(1);
  expect(vi.mocked(previewSubtitleOcr).mock.calls[0]?.[2].timestampsMs).toHaveLength(24);
  const frameCheckpoint = Object.entries(runtime.jobs.get(job.id)!.checkpoints).find(([key]) =>
    key.startsWith('ocr-frames-'),
  );
  expect(frameCheckpoint?.[1]).toHaveLength(24);
});

it('resumes API frame checkpoints created with the default eight-frame signature', async () => {
  const { job, engine, run } = await setup();
  engine.name = 'vision-api-fixture';
  engine.batchConcurrency = 1;
  const oldEngineKey = createHash('sha256')
    .update(engine.name + ':all')
    .digest('hex')
    .slice(0, 16);
  for (const offset of [0, 8, 16]) {
    const frames = Array.from({ length: 8 }, (_, index) => ({
      atMs: (offset + index) * 250,
      cropUrl: null,
      lines: [
        {
          text: 'Previously paid API transcript.',
          confidence: null,
          language: 'en' as const,
          kept: true,
        },
      ],
    }));
    runtime.jobs.checkpoint(
      job.id,
      `ocr-frames-${oldEngineKey}-fixture.mp4-${offset}`,
      frames,
      job.runId,
    );
  }

  await run();

  expect(previewSubtitleOcr).not.toHaveBeenCalled();
});
it('limits concurrency to two, preserves chronology despite reversed completion, and checkpoints each batch', async () => {
  const { job, run } = await setup();
  const reportedFrames: number[] = [];
  const release = new Map<number, () => void>();
  let running = 0,
    peak = 0;
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_runtime, _id, input) => {
    const at = input.timestampsMs[0]!;
    running++;
    peak = Math.max(peak, running);
    await new Promise<void>((resolve) => release.set(at, resolve));
    running--;
    return {
      engine: 'fixture',
      warnings: [],
      frames: input.timestampsMs.map((atMs) => ({
        atMs,
        cropUrl: null,
        lines: [
          {
            text: (
              {
                0: 'First sentence.',
                2000: 'Another different thought.',
                4000: 'Last words here.',
              } as Record<number, string>
            )[at]!,
            confidence: 1,
            language: 'en',
            kept: true,
          },
        ],
      })),
    };
  });
  const task = run((step, _title, _detail, completed) => {
    if (step === 'frames' && typeof completed === 'number') reportedFrames.push(completed);
  });
  await vi.waitFor(() => expect(release.size).toBe(2));
  release.get(2000)!();
  await vi.waitFor(() => expect(running).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 270));
  expect(previewSubtitleOcr).toHaveBeenCalledTimes(2);
  release.get(0)!();
  await vi.waitFor(() => expect(release.size).toBe(3));
  release.get(4000)!();
  const result = await task;
  expect(
    reportedFrames.every((count, index) => index === 0 || count >= reportedFrames[index - 1]!),
  ).toBe(true);
  expect(reportedFrames.at(-1)).toBe(24);
  expect(peak).toBe(2);
  expect(
    Object.keys(runtime.jobs.get(job.id)!.checkpoints).filter((k) => k.startsWith('ocr-frames-')),
  ).toHaveLength(3);
  const segments = runtime.store
    .readFullSnapshot()
    .segments.filter((s) => s.revisionId === result.revisionId);
  expect(segments.map((s) => s.text)).toEqual([
    'First sentence.',
    'Another different thought.',
    'Last words here.',
  ]);
});
it('aborts and drains sibling requests after a failure before closing the engine', async () => {
  const { run, engine } = await setup();
  let rejectFirst!: (error: Error) => void;
  let siblingAborted = false;
  vi.mocked(previewSubtitleOcr).mockImplementation(
    async (_runtime, _id, input, _engine, signal) => {
      if (input.timestampsMs[0] === 0)
        return new Promise((_, reject) => {
          rejectFirst = reject;
        });
      return new Promise((_, reject) =>
        signal!.addEventListener(
          'abort',
          () => {
            siblingAborted = true;
            reject(signal!.reason);
          },
          { once: true },
        ),
      );
    },
  );
  const task = run();
  const assertion = expect(task).rejects.toThrow('fixture failure');
  await vi.waitFor(() => expect(previewSubtitleOcr).toHaveBeenCalledTimes(2));
  rejectFirst(new Error('fixture failure'));
  await assertion;
  expect(siblingAborted).toBe(true);
  expect(engine.close).toHaveBeenCalledTimes(1);
  expect(previewSubtitleOcr).toHaveBeenCalledTimes(2);
  expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(0);
});
it('preserves a later offset upstream failure when it aborts the first active batch', async () => {
  const { run, engine } = await setup();
  const upstreamFailure = new Error('upstream HTTP 504 fixture');
  let firstBatchAborted = false;
  vi.mocked(previewSubtitleOcr).mockImplementation(
    async (_runtime, _id, input, _engine, signal) => {
      if (input.timestampsMs[0] === 0)
        return new Promise((_, reject) =>
          signal!.addEventListener(
            'abort',
            () => {
              firstBatchAborted = true;
              reject(signal!.reason);
            },
            { once: true },
          ),
        );
      throw upstreamFailure;
    },
  );

  const task = run();
  await expect(task).rejects.toBe(upstreamFailure);
  expect(firstBatchAborted).toBe(true);
  expect(engine.close).toHaveBeenCalledOnce();
  expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(0);
});
it('cancels both active batches when the task is stopped and starts no later batch', async () => {
  const { run, job, engine } = await setup();
  let aborted = 0;
  vi.mocked(previewSubtitleOcr).mockImplementation(
    async (_r, _id, _input, _engine, signal) =>
      new Promise((_, reject) =>
        signal!.addEventListener(
          'abort',
          () => {
            aborted++;
            reject(signal!.reason);
          },
          { once: true },
        ),
      ),
  );
  const task = run().then(
    () => null,
    (error) => error,
  );
  await vi.waitFor(() => expect(previewSubtitleOcr).toHaveBeenCalledTimes(2));
  runtime.jobs.cancel(job.id);
  expect(await task).toBeInstanceOf(Error);
  expect(aborted).toBe(2);
  expect(previewSubtitleOcr).toHaveBeenCalledTimes(2);
  expect(engine.close).toHaveBeenCalledTimes(1);
  expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(0);
});

it('expands recognized keyframes to every sampling timestamp, including blank intervals', async () => {
  const { job, engine, run } = await setup();
  engine.keyframeThreshold = 0.03;
  const width = 480,
    height = 40;
  const dark = Buffer.alloc(width * height * 4),
    light = Buffer.alloc(width * height * 4, 255);
  const a = jpeg.encode({ width, height, data: dark }, 90).data;
  const b = jpeg.encode({ width, height, data: light }, 90).data;
  vi.mocked(videoFrameBatch).mockImplementation(async (_r, _id, times) =>
    times.map((t) => (t < 2000 || t >= 4000 ? a : b)),
  );
  vi.mocked(previewSubtitleOcr).mockImplementation(
    async (_r, _id, input, _e, _s, _c, processing) => {
      expect(processing!.images).toHaveLength(3);
      expect(input.timestampsMs).toEqual([0, 2000, 4000]);
      return {
        engine: 'fixture',
        warnings: [],
        frames: input.timestampsMs.map((atMs) => ({
          atMs,
          cropUrl: null,
          lines:
            atMs === 2000
              ? []
              : [
                  {
                    text: atMs === 0 ? 'First sentence.' : 'Last words here.',
                    confidence: 1,
                    language: 'en' as const,
                    kept: true,
                  },
                ],
        })),
      };
    },
  );
  await run();
  const checkpoints = runtime.jobs.get(job.id)!.checkpoints;
  const frames = Object.entries(checkpoints)
    .filter(([key]) => key.startsWith('ocr-frames-'))
    .flatMap(([, v]) => v as { atMs: number; lines: unknown[]; visualGroupStartMs?: number }[]);
  expect(frames.map((f) => f.atMs)).toEqual(Array.from({ length: 24 }, (_, i) => i * 250));
  expect([...new Set(frames.map((frame) => frame.visualGroupStartMs))]).toEqual([0, 2000, 4000]);
  expect(frames.filter((f) => f.lines.length === 0).map((f) => f.atMs)).toEqual([
    2000, 2250, 2500, 2750, 3000, 3250, 3500, 3750,
  ]);
  expect(previewSubtitleOcr).toHaveBeenCalledTimes(1);
});

it('resumes a failed task without recognizing any already checkpointed successful batch', async () => {
  const { job, engine, run } = await setup();
  const previousCalibration = {
    engine: 'local_bilingual' as const,
    secondsPerFrame: 0.25,
    skipRatio: 0.5,
    sampledFrames: 24,
    observedAt: '2026-01-01T00:00:00.000Z',
  };
  Object.assign(engine, { calibrationKind: previousCalibration.engine });
  await saveSubtitleOcrPerformance(runtime.dir, previousCalibration);
  engine.batchConcurrency = 1;
  let fail = true;
  const recognized: number[] = [];
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => {
    const first = input.timestampsMs[0]!;
    recognized.push(first);
    if (first === 2000 && fail) throw new Error('服务端不可达（HTTP 522），可以稍后从断点继续');
    return {
      engine: 'fixture',
      warnings: [],
      frames: input.timestampsMs.map((atMs) => ({
        atMs,
        cropUrl: null,
        lines: [
          {
            text:
              first === 0
                ? 'First sentence.'
                : first === 2000
                  ? 'Second sentence.'
                  : 'Last sentence.',
            confidence: 1,
            language: 'en' as const,
            kept: true,
          },
        ],
      })),
    };
  });
  await expect(run()).rejects.toThrow('HTTP 522');
  expect(recognized).toEqual([0, 2000]);
  runtime.jobs.update(job.id, { status: 'failed', error: 'HTTP 522' }, job.runId);
  const directory = runtime.dir;
  runtime.store.close();
  runtime = await createRuntime(directory);
  runtime.jobs.retry(job.id);
  const resumed = runtime.jobs.claim()!;
  fail = false;
  const adapters = defaultAdapters(runtime.dir);
  const result = await subtitleOcr(
    runtime,
    resumed,
    engine,
    adapters.parser,
    adapters.acousticAligner,
    () => {},
  );
  expect(recognized).toEqual([0, 2000, 2000, 4000]);
  expect(
    runtime.store
      .readFullSnapshot()
      .segments.filter((s) => s.revisionId === result.revisionId)
      .map((s) => s.text),
  ).toEqual(['First sentence.', 'Second sentence.', 'Last sentence.']);
  await expect(readSubtitleOcrPerformance(runtime.dir)).resolves.toEqual(previousCalibration);
});

it('does not replace a fresh OCR calibration when the keyframe plan is reused', async () => {
  const { job, engine, run } = await setup();
  const input = subtitleTaskSchema.parse(job.input);
  const region = {
    top: input.region.top,
    bottom: input.region.bottom,
    left: input.region.left,
    right: input.region.right,
  };
  const jpegBytes = jpeg.encode(
    { width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) },
    90,
  ).data;
  vi.mocked(videoFrameBatch).mockResolvedValue(Array.from({ length: 24 }, () => jpegBytes));
  const keyframeOptions = {
    materialId: input.materialId,
    videoKey: 'fixture.mp4',
    start: 0,
    end: 6000,
    step: 250,
    region,
    width: 960,
    threshold: 0.06,
    maxReuseMs: 2500,
    adaptiveObservations: engine.adaptiveObservations,
    signal: new AbortController().signal,
    progress: () => {},
  };
  const prepared = await prepareSubtitleKeyframes(runtime, job, keyframeOptions);
  expect(prepared.reused).toBe(false);
  const planKeysBefore = Object.keys(runtime.jobs.get(job.id)!.checkpoints).filter((key) =>
    key.startsWith('ocrKeyframePlan-'),
  );
  expect(videoFrameBatch).toHaveBeenCalledTimes(1);

  const previousCalibration = {
    engine: 'local_bilingual' as const,
    secondsPerFrame: 0.42,
    skipRatio: 0.5,
    sampledFrames: 24,
    observedAt: '2026-01-01T00:00:00.000Z',
  };
  await saveSubtitleOcrPerformance(runtime.dir, previousCalibration);
  Object.assign(engine, {
    name: 'RapidOCR fixture',
    calibrationKind: previousCalibration.engine,
    keyframeThreshold: 0.06,
    keyframeMaxReuseMs: 2500,
    frameBatchSize: 32,
    batchConcurrency: 1 as const,
  });
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_runtime, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'Cached keyframe transcript.',
          confidence: 0.99,
          language: 'en' as const,
          kept: true,
        },
      ],
    })),
  }));

  await run();

  expect(
    Object.keys(runtime.jobs.get(job.id)!.checkpoints).filter((key) =>
      key.startsWith('ocrKeyframePlan-'),
    ),
  ).toEqual(planKeysBefore);
  expect(videoFrameBatch).toHaveBeenCalledTimes(1);
  await expect(readSubtitleOcrPerformance(runtime.dir)).resolves.toEqual(previousCalibration);
});

it('cleans local OCR before segmentation while preserving raw frame evidence and diagnostics', async () => {
  const { job, engine, run } = await setup();
  engine.cleanupLocalText = true;
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      visualGroupStartMs: 0,
      lines: [
        {
          text: 'away thousands of chips.',
          language: 'en' as const,
          kept: true,
          confidence: 0.99,
          bounds: { left: 500, top: 5, right: 900, bottom: 35 },
        },
        {
          text: 'And AMD is just gonna throw',
          language: 'en' as const,
          kept: true,
          confidence: 0.99,
          bounds: { left: 50, top: 6, right: 480, bottom: 36 },
        },
        {
          text: 'example.com/docs',
          language: 'en' as const,
          kept: true,
          confidence: 0.99,
          bounds: { left: 10, top: 35, right: 300, bottom: 44 },
        },
      ],
    })),
  }));
  const result = await run();
  expect(
    runtime.store
      .readFullSnapshot()
      .segments.filter((s) => s.revisionId === result.revisionId)
      .map((s) => s.text),
  ).toEqual(['And AMD is just gonna throw away thousands of chips.']);
  const checkpoints = runtime.jobs.get(job.id)!.checkpoints;
  expect(checkpoints.ocrCleanup).toMatchObject({
    version: 'local-cleanup-v1',
    removed: expect.any(Array),
  });
  const raw = Object.entries(checkpoints).find(([key]) => key.startsWith('ocr-frames-'))![1] as {
    lines: { text: string }[];
  }[];
  expect(raw[0]!.lines[0]!.text).toBe('away thousands of chips.');
});

it.each([false, true])(
  'applies shared cue deduplication and saves evidence for local=%s',
  async (local) => {
    const { job, engine } = await setup();
    engine.cleanupLocalText = local;
    vi.mocked(previewSubtitleOcr).mockImplementation(async (_runtime, _id, input) => ({
      engine: 'fixture',
      warnings: [],
      frames: input.timestampsMs.map((atMs) => ({
        atMs,
        cropUrl: null,
        lines:
          atMs === 1000
            ? []
            : [
                {
                  text: 'We need more storage.',
                  language: 'en' as const,
                  confidence: 1,
                  kept: true,
                },
              ],
      })),
    }));
    const adapters = defaultAdapters(runtime.dir);
    const result = await subtitleOcr(
      runtime,
      job,
      engine,
      adapters.parser,
      adapters.acousticAligner,
      () => {},
    );
    const saved = runtime.store
      .readFullSnapshot()
      .segments.filter((s) => s.revisionId === result.revisionId);
    expect(saved.map((s) => s.text)).toEqual(['We need more storage.']);
    const task = runtime.jobs.get(job.id);
    expect(task?.checkpoints.subtitleDeduplication).toMatchObject({ version: 'temporal-v3' });
  },
);

it('keeps versioned CTC boundaries even when they differ from subtitle display time by over 1.5s', async () => {
  const { job, engine } = await setup();
  job.input.timing = 'align';
  runtime.store.put('media', 'fixture', {
    id: 'fixture',
    originalName: 'unused.wav',
    mimeType: 'audio/wav',
    size: 0,
    sha256: '0'.repeat(64),
    createdAt: '2026-10-30T00:00:00.000Z',
    filename: 'unused.wav',
    durationMs: 6000,
  });
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: atMs < 3000 ? 'First sentence.' : 'Second sentence.',
          confidence: 1,
          language: 'en' as const,
          kept: true,
        },
      ],
    })),
  }));
  const adapters = defaultAdapters(runtime.dir);
  const r = await subtitleOcr(
    runtime,
    job,
    engine,
    adapters.parser,
    {
      align: async (input) => {
        const result = await adapters.aligner.align({
          ...input,
          document: {
            ...input.document,
            segments: input.document.segments.map((s, i) => ({
              ...s,
              timeStartMs: i === 0 ? 1900 : 4100,
              timeEndMs: i === 0 ? 4000 : 5900,
            })),
          },
        });
        result.provider = 'wav2vec2-base-960h-onnx-int8-v2-c9567efbe9c1';
        return result;
      },
    },
    () => {},
  );
  const saved = runtime.store
    .readFullSnapshot()
    .segments.filter((s) => s.revisionId === r.revisionId);
  expect(saved[0]).toMatchObject({
    timeStartMs: 1900,
    timeEndMs: 4000,
    playbackStartMs: 1820,
    playbackEndMs: 4120,
  });
  expect(r.warnings.join(' ')).not.toContain('偏离字幕');
});

it('refreshes static local captions for independent voting and resumes their timestamp mapping', async () => {
  const { job, engine, run } = await setup();
  engine.keyframeThreshold = 0.03;
  engine.keyframeMaxReuseMs = 750;
  const frame = jpeg.encode({ width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) }, 90).data;
  vi.mocked(videoFrameBatch).mockImplementation(async (_r, _id, times) => times.map(() => frame));
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'An independently observed sentence.',
          confidence: 1,
          language: 'en' as const,
          kept: true,
        },
      ],
    })),
  }));
  await run();
  const frames = Object.entries(runtime.jobs.get(job.id)!.checkpoints)
    .filter(([key]) => key.startsWith('ocr-frames-'))
    .flatMap(([, v]) => v as { atMs: number; recognitionAtMs: number }[]);
  expect(frames.map((f) => f.atMs)).toEqual(Array.from({ length: 24 }, (_, i) => i * 250));
  expect([...new Set(frames.map((f) => f.recognitionAtMs))]).toEqual([
    0, 750, 1500, 2250, 3000, 3750, 4500, 5250,
  ]);
  expect(frames.every((f) => f.atMs >= f.recognitionAtMs && f.atMs - f.recognitionAtMs < 750)).toBe(
    true,
  );
  vi.mocked(previewSubtitleOcr).mockClear();
  vi.mocked(videoFrameBatch).mockClear();
  await run();
  expect(previewSubtitleOcr).not.toHaveBeenCalled();
  expect(videoFrameBatch).not.toHaveBeenCalled();
});

it('resumes checkpointed observations after a later failure without re-recognizing them', async () => {
  const { job, engine, run } = await setup();
  engine.keyframeThreshold = 0.03;
  engine.adaptiveObservations = true;
  engine.cleanupLocalText = true;
  const picture = jpeg.encode(
    { width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) },
    90,
  ).data;
  vi.mocked(videoFrameBatch).mockImplementation(async (_r, _id, times) => times.map(() => picture));
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'This is one complete subtitle.',
          confidence: 1,
          language: 'en' as const,
          kept: true,
        },
      ],
    })),
  }));
  const checkpoint = runtime.jobs.checkpoint.bind(runtime.jobs);
  let failPerformanceCheckpoint = true;
  const checkpointSpy = vi
    .spyOn(runtime.jobs, 'checkpoint')
    .mockImplementation((id, key, value, runId) => {
      if (key === 'ocrPerformance' && failPerformanceCheckpoint) {
        failPerformanceCheckpoint = false;
        throw new Error('fixture performance checkpoint failure');
      }
      checkpoint(id, key, value, runId);
    });
  await expect(run()).rejects.toThrow('fixture performance checkpoint failure');
  const points = runtime.jobs.get(job.id)!.checkpoints;
  expect(points.ocrObservations).toMatchObject({ counts: [3], insufficient: [], additional: 1 });
  expect(Object.keys(points).filter((key) => key.startsWith('ocr-observations-'))).toHaveLength(1);
  expect(points.subtitleOutput).toBeUndefined();

  runtime.jobs.update(job.id, { status: 'failed' }, job.runId);
  runtime.jobs.retry(job.id);
  const resumed = runtime.jobs.claim()!;
  checkpointSpy.mockRestore();
  vi.mocked(previewSubtitleOcr).mockClear();
  vi.mocked(videoFrameBatch).mockClear();
  const adapters = defaultAdapters(runtime.dir);
  const result = await subtitleOcr(
    runtime,
    resumed,
    engine,
    adapters.parser,
    adapters.acousticAligner,
    () => {},
  );
  expect(result.keyframes?.selectedFrames).toBe(3);
  expect(previewSubtitleOcr).not.toHaveBeenCalled();
  expect(videoFrameBatch).not.toHaveBeenCalled();
  expect(runtime.jobs.get(job.id)?.checkpoints.subtitleOutput).toMatchObject({
    revisionId: result.revisionId,
  });
});

it('restores adaptive crop checkpoints in a new task and re-extracts a missing supplemental crop', async () => {
  const { job, engine, run } = await setup();
  engine.keyframeThreshold = 0.03;
  engine.adaptiveObservations = true;
  engine.cleanupLocalText = true;
  const picture = jpeg.encode(
    { width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) },
    90,
  ).data;
  vi.mocked(videoFrameBatch).mockImplementation(async (_r, _id, times) => times.map(() => picture));
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'This is one complete subtitle.',
          confidence: 1,
          language: 'en' as const,
          kept: true,
        },
      ],
    })),
  }));
  const firstOutput = await run();
  // The handler is called directly here; mirror the runner's terminal transition
  // before claiming another heavy local task.
  runtime.jobs.update(job.id, { status: 'needs_review', output: firstOutput }, job.runId);
  const checkpoints = runtime.jobs.get(job.id)!.checkpoints;
  const plan = Object.entries(checkpoints).find(([k]) => k.startsWith('ocrKeyframePlan-'))![1] as {
    version: string;
    entries: { filename: string }[];
  };
  const supplemental = Object.entries(checkpoints).find(([k]) =>
    k.startsWith('ocr-observations-'),
  )![1] as { atMs: number }[];
  const missing = plan.entries[0]!.filename.replace(
    /-0\.jpg$/,
    '-' + supplemental[0]!.atMs / 250 + '.jpg',
  );
  await rm(missing);
  runtime.jobs.enqueue('subtitle_ocr', job.input);
  const next = runtime.jobs.claim()!;
  runtime.jobs.update(next.id, {
    checkpoints: Object.fromEntries(
      Object.entries(checkpoints).filter(
        ([k]) => k.startsWith('ocr-frames-') || k.startsWith('ocrKeyframePlan-'),
      ),
    ),
  });
  vi.mocked(videoFrameBatch).mockClear();
  const adapters = defaultAdapters(runtime.dir);
  const result = await subtitleOcr(
    runtime,
    next,
    engine,
    adapters.parser,
    adapters.acousticAligner,
    () => {},
  );
  expect(result.keyframes?.selectedFrames).toBe(3);
  expect(videoFrameBatch).toHaveBeenCalledTimes(1);
  expect(vi.mocked(videoFrameBatch).mock.calls[0]![2]).toEqual([supplemental[0]!.atMs]);
});

it('removes a supplemental crop file when OCR is cancelled during crop word recognition', async () => {
  const { job, engine, run } = await setup();
  engine.keyframeThreshold = 0.03;
  engine.adaptiveObservations = true;
  engine.cleanupLocalText = true;
  const cachedCropPaths: string[] = [];
  const picture = jpeg.encode(
    { width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) },
    90,
  ).data;
  vi.mocked(videoFrameBatch).mockImplementation(async (_r, _id, times) => times.map(() => picture));
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'decent graphics card is here.',
          confidence: 0.99,
          language: 'en' as const,
          kept: true,
          bounds: { left: 50, right: 470, top: 0, bottom: 40 },
        },
        {
          text: 'example.com/docs',
          confidence: 0.95,
          language: 'en' as const,
          kept: true,
          bounds: { left: 0, right: 25, top: 20, bottom: 38 },
        },
      ],
    })),
  }));
  Object.assign(engine, {
    recognizeCropWords: vi.fn(async (path: string | Uint8Array) => {
      if (typeof path === 'string') cachedCropPaths.push(path);
      return 'a decent graphics card is here.'.split(' ').map((text, index) => ({
        text,
        confidence: 0.99,
        bounds: { left: 30 + 50 * index, right: 45 + 50 * index, top: 2, bottom: 35 },
      }));
    }),
  });
  const firstOutput = await run();
  runtime.jobs.update(job.id, { status: 'needs_review', output: firstOutput }, job.runId);
  const checkpoints = runtime.jobs.get(job.id)!.checkpoints;
  const plan = Object.entries(checkpoints).find(([key]) =>
    key.startsWith('ocrKeyframePlan-'),
  )![1] as {
    version: string;
    entries: { filename: string }[];
  };
  const cropPath = cachedCropPaths[0];
  if (!cropPath) throw new Error('fixture did not produce a cached crop');
  await rm(cropPath);
  const planKey = Object.keys(checkpoints).find((key) => key.startsWith('ocrKeyframePlan-'))!;
  const replacementPath = plan.entries.find((entry) => entry.filename !== cropPath)?.filename;
  const resumePlan = {
    ...plan,
    entries: plan.entries.map((entry) =>
      entry.filename === cropPath && replacementPath
        ? { ...entry, filename: replacementPath }
        : entry,
    ),
  };

  runtime.jobs.enqueue('subtitle_ocr', job.input);
  const resumed = runtime.jobs.claim()!;
  runtime.jobs.update(resumed.id, {
    checkpoints: Object.fromEntries(
      Object.entries(checkpoints)
        .filter(([key]) => key.startsWith('ocr-frames-') || key.startsWith('ocrKeyframePlan-'))
        .map(([key, value]) => [key, key === planKey ? resumePlan : value]),
    ),
  });
  const closeCallsBeforeResume = engine.close.mock.calls.length;
  const adapters = defaultAdapters(runtime.dir);
  const cropStarted = new Promise<string>((resolve) => {
    Object.assign(engine, {
      recognizeCropWords: vi.fn(async (path: string | Uint8Array, signal: AbortSignal) => {
        if (typeof path !== 'string') throw new Error('expected a temporary crop path');
        await expect(readFile(path)).resolves.toBeInstanceOf(Buffer);
        const waiting = new Promise<never>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
        runtime.jobs.cancel(resumed.id);
        resolve(path);
        return waiting;
      }),
    });
  });
  const stopped = subtitleOcr(
    runtime,
    resumed,
    engine,
    adapters.parser,
    adapters.acousticAligner,
    () => {},
  ).then(
    () => null,
    (error) => error,
  );
  const temporaryCrop = await cropStarted;
  expect(basename(dirname(temporaryCrop))).toBe('tmp');
  expect(basename(temporaryCrop)).toMatch(/^[0-9a-f-]+\.jpg$/);

  expect(await stopped).toBeInstanceOf(Error);
  expect(engine.close.mock.calls.length).toBeGreaterThan(closeCallsBeforeResume);
  await expect(readFile(temporaryCrop)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(1);
});

it('persists supported crop insertions and reuses word-box checkpoints without calling OCR twice', async () => {
  const { job, engine, run } = await setup();
  engine.keyframeThreshold = 0.03;
  engine.adaptiveObservations = true;
  engine.cleanupLocalText = true;
  const picture = jpeg.encode(
    { width: 480, height: 40, data: Buffer.alloc(480 * 40 * 4) },
    90,
  ).data;
  vi.mocked(videoFrameBatch).mockImplementation(async (_r, _id, times) => times.map(() => picture));
  vi.mocked(previewSubtitleOcr).mockImplementation(async (_r, _id, input) => ({
    engine: 'fixture',
    warnings: [],
    frames: input.timestampsMs.map((atMs) => ({
      atMs,
      cropUrl: null,
      lines: [
        {
          text: 'decent graphics card is here.',
          confidence: 0.99,
          language: 'en' as const,
          kept: true,
          bounds: { left: 50, right: 470, top: 0, bottom: 40 },
        },
        {
          text: 'example.com/docs',
          confidence: 0.95,
          language: 'en' as const,
          kept: true,
          bounds: { left: 0, right: 25, top: 20, bottom: 38 },
        },
      ],
    })),
  }));
  const crop = vi.fn(async () =>
    'a decent graphics card is here.'.split(' ').map((text, i) => ({
      text,
      confidence: 0.99,
      bounds: { left: 30 + 50 * i, right: 45 + 50 * i, top: 2, bottom: 35 },
    })),
  );
  Object.assign(engine, {
    recognizeCropWords: crop,
    calibrationKind: 'local_bilingual' as const,
    getProfile: () => ({ images: 3, totalSeconds: 0.2 }),
  });
  const result = await run();
  expect(crop).toHaveBeenCalledTimes(2);
  expect(
    runtime.store
      .readFullSnapshot()
      .segments.filter((s) => s.revisionId === result.revisionId)
      .map((s) => s.text),
  ).toEqual(['a decent graphics card is here.']);
  const points = runtime.jobs.get(job.id)!.checkpoints;
  expect(points.subtitleCropWords).toMatchObject({ changes: [{ words: ['a'] }] });
  expect(points.ocrPerformance).toMatchObject({
    images: 3,
    sampledFrames: 24,
    selectedFrames: 3,
    skipRatio: 0.875,
  });
  await expect(readSubtitleOcrPerformance(runtime.dir)).resolves.toMatchObject({
    engine: 'local_bilingual',
    sampledFrames: 24,
    skipRatio: 0.875,
  });
  runtime.jobs.update(job.id, {
    checkpoints: Object.fromEntries(Object.entries(points).filter(([k]) => k !== 'subtitleOutput')),
  });
  crop.mockClear();
  await run().catch(() => {});
  expect(crop).not.toHaveBeenCalled();
});
