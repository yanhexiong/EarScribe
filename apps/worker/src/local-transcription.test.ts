import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clipAudio: vi.fn(),
  resolveModelDirectory: vi.fn(),
  savePerformance: vi.fn(),
  beforeRequest: vi.fn(),
  processThreads: vi.fn(),
  workerShutdown: vi.fn(),
}));

vi.mock('@listening/runtime', async (loadActual) => {
  const actual = await loadActual<typeof import('@listening/runtime')>();
  return {
    ...actual,
    clipAudio: mocks.clipAudio,
    resolveLocalSpeechModelDirectory: mocks.resolveModelDirectory,
    saveSpeechPerformance: mocks.savePerformance,
    LocalJsonLineProcess: class {
      constructor(options: { env: Record<string, string> }) {
        mocks.processThreads(options.env.LISTENING_OCR_CPU_THREADS);
      }
      async request(input: {
        id: string;
        message: Record<string, unknown>;
        signal: AbortSignal;
        onProgress?: (event: Record<string, unknown>) => void;
      }) {
        await mocks.beforeRequest(input.signal);
        input.onProgress?.({
          id: input.id,
          event: 'progress',
          stage: 'model_loaded',
          elapsedMs: 2,
        });
        input.onProgress?.({
          id: input.id,
          event: 'progress',
          stage: 'transcribing',
          completedMs: 1000,
        });
        return {
          id: input.id,
          model: input.message.modelId,
          language: input.message.language,
          durationMs: 2000,
          modelLoadMs: 2,
          inferenceMs: 4,
          text: input.message.language === 'zh' ? '你好世界。' : 'Hello world.',
          segments: [
            {
              text: input.message.language === 'zh' ? '你好世界。' : 'Hello world.',
              startMs: 0,
              endMs: 1000,
            },
          ],
          words:
            input.message.language === 'zh'
              ? [
                  { text: '你好', startMs: 0, endMs: 500, confidence: 0.9 },
                  { text: '世界。', startMs: 500, endMs: 1000, confidence: 0.9 },
                ]
              : [
                  { text: 'Hello', startMs: 0, endMs: 500, confidence: 0.9 },
                  { text: 'world.', startMs: 500, endMs: 1000, confidence: 0.9 },
                ],
        };
      }

      async shutdown() {
        mocks.workerShutdown();
      }
    },
  };
});

import {
  runtimeRecordDecoders,
  resolveLocalOcrCpuLayout,
  type Runtime,
  type StoredMedia,
} from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import type {
  AcousticAlignmentPreparationInput,
  AcousticAlignmentInput,
  AcousticAlignerPort,
  AudioTextAlignmentResult,
} from '@listening/materials';
import { ctcAudioCachePath } from '@listening/materials';
import { localTranscribe } from './local-transcription.js';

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

function isPcmWav(buffer: Buffer) {
  return (
    buffer.length >= 44 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE' &&
    buffer.readUInt16LE(20) === 1 &&
    buffer.readUInt16LE(22) === 1 &&
    buffer.readUInt32LE(24) === 16_000 &&
    buffer.readUInt16LE(34) === 16
  );
}

describe('local transcription worker', () => {
  let runtime: Runtime;

  beforeEach(async () => {
    mocks.beforeRequest.mockReset();
    vi.stubEnv('LISTENING_OCR_CPU_THREADS', '4');
    const dir = await mkdtemp(join(tmpdir(), 'listening-local-transcribe-'));
    runtime = await createRuntime(dir);
    const mediaBytes = Buffer.from('fixture audio');
    await writeFile(join(dir, 'media', 'audio.wav'), mediaBytes);
    const media: StoredMedia = {
      id: 'audio',
      filename: 'audio.wav',
      originalName: 'audio.wav',
      mimeType: 'audio/wav',
      durationMs: 4000,
      size: mediaBytes.length,
      sha256: createHash('sha256').update(mediaBytes).digest('hex'),
      createdAt: new Date().toISOString(),
    };
    runtime.store.put('media', media.id, media);
    runtime.app.createMaterial({
      title: 'Local speech fixture',
      mediaId: media.id,
      durationMs: media.durationMs,
      initialText: 'Old text.',
      initialSegments: [
        {
          text: 'Old text.',
          textStartOffset: 0,
          textEndOffset: 9,
          timeStartMs: null,
          timeEndMs: null,
          alignmentStatus: 'unmatched',
        },
      ],
    });
    mocks.clipAudio.mockImplementation(
      async (clipDir: string, _media: unknown, startMs: number, endMs: number) => {
        const path = join(clipDir, 'tmp', 'clip.wav');
        await writeFile(path, startMs === 0 && endMs === 4000 ? pcmHeader() : 'fixture clip');
        return { path, offsetMs: startMs };
      },
    );
    mocks.resolveModelDirectory.mockResolvedValue(join(dir, 'models', 'small.en'));
    mocks.savePerformance.mockResolvedValue(undefined);
  });

  function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  async function expectResourcesReleased(jobId: string) {
    expect(runtime.store.get('localInference', 'cpu')).toBeUndefined();
    expect(runtime.store.get('localInference', 'model:small.en')).toBeUndefined();
    expect(mocks.workerShutdown).toHaveBeenCalledOnce();
    await expect(readFile(join(runtime.dir, 'tmp', 'clip.wav'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(runtime.jobs.getSummary(jobId)?.status).toBe('cancelled');
  }

  afterEach(async () => {
    const dir = runtime.dir;
    runtime.store.close();
    await rm(dir, { recursive: true, force: true });
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  function runningTask(
    options: {
      modelId?: 'small.en' | 'large-v3-turbo';
      language?: 'en' | 'zh';
      materialLanguage?: 'en' | 'zh';
      startMs?: number;
      endMs?: number;
    } = {},
  ) {
    const material = options.materialLanguage
      ? runtime.app.createMaterial({
          title: 'Language-specific fixture',
          language: options.materialLanguage,
          mediaId: 'audio',
          durationMs: 4000,
        }).material
      : runtime.store.readMaterialCatalog().materials[0]!;
    const job = runtime.jobs.enqueue('local_transcribe', {
      materialId: material.id,
      modelId: options.modelId ?? 'small.en',
      startMs: options.startMs ?? 0,
      endMs: options.endMs ?? 2000,
      language: options.language ?? 'en',
    });
    const claimed = runtime.jobs.claim();
    expect(claimed?.id).toBe(job.id);
    if (!claimed) throw new Error('local transcription fixture job was not claimed');
    return { materialId: material.id, job: claimed };
  }

  function ctcAligner(): AcousticAlignerPort {
    return {
      align: vi.fn(async (input: AcousticAlignmentInput): Promise<AudioTextAlignmentResult> => {
        const clip = await readFile(input.audioPath);
        expect(clip.equals(Buffer.from('fixture clip')) || isPcmWav(clip)).toBe(true);
        input.onProgress?.({
          label: 'fixture CTC',
          status: 'running',
          completed: 1,
          total: 2,
          unit: 'seconds',
        });
        const offset = input.audio.originalOffsetMs ?? 0;
        return {
          schemaVersion: 1,
          documentId: input.document.id,
          status: 'aligned',
          segments: input.document.segments.map((segment) => ({
            segmentId: segment.id,
            sourceStartOffset: segment.startOffset,
            sourceEndOffset: segment.endOffset,
            timeStartMs: offset,
            timeEndMs: offset + 500,
            status: 'aligned',
            confidence: 0.98,
            evidence: ['fixture_ctc_boundary'],
          })),
          words: [],
          unmatchedText: [],
          unmatchedAudio: [],
          matchedWordCount: 2,
          sourceWordCount: 2,
          timedWordCount: 2,
          confidence: 0.98,
          confidenceBasis: 'provider',
          method: 'acoustic_forced_alignment',
          provider: 'fixture-ctc',
          modelSha256: 'c'.repeat(64),
          warnings: [],
        };
      }),
    };
  }

  it('keeps the full PCM track after ASR and reuses it for the next partial clip', async () => {
    const { job } = runningTask({ startMs: 0, endMs: 4000 });
    const aligner = ctcAligner();
    const preparedPaths: string[] = [];
    aligner.prepareEmissions = vi.fn(async (input) => {
      preparedPaths.push(input.audioPath);
    });

    await localTranscribe(runtime, job, () => {}, aligner);

    const media = runtime.store.get('media', 'audio', runtimeRecordDecoders.media);
    if (!media) throw new Error('fixture media missing');
    const cachePath = ctcAudioCachePath(runtime.dir, media.id, media.sha256);
    await expect(readFile(cachePath)).resolves.toSatisfy(isPcmWav);
    expect(preparedPaths).toEqual([cachePath]);
    expect(mocks.clipAudio).toHaveBeenCalledTimes(1);
    expect(mocks.clipAudio).toHaveBeenCalledWith(
      runtime.dir,
      media,
      0,
      media.durationMs,
      'wav',
      expect.any(AbortSignal),
    );

    runtime.jobs.cancel(job.id);
    mocks.clipAudio.mockClear();
    const partial = runningTask({ startMs: 1000, endMs: 3000 });
    await localTranscribe(runtime, partial.job, () => {}, aligner);
    expect(mocks.clipAudio).toHaveBeenCalledTimes(1);
    expect(mocks.clipAudio).toHaveBeenCalledWith(
      runtime.dir,
      media,
      1000,
      3000,
      'wav',
      expect.any(AbortSignal),
    );
    await expect(readFile(cachePath)).resolves.toSatisfy(isPcmWav);
  });

  it('uses English CTC with the clip offset and reuses the committed output checkpoint', async () => {
    const { materialId, job } = runningTask({ startMs: 1000, endMs: 3000 });
    const progress = vi.fn();
    const aligner = ctcAligner();
    const output = await localTranscribe(runtime, job, progress, aligner);
    const saved = runtime.jobs.getCheckpoint(job.id, 'localTranscriptionOutput');
    const revision = runtime.store.read({ aggregate: 'revision', id: output.revisionId });
    const createdRevision = revision.materialRevisions.find(
      (item) => item.id === output.revisionId,
    );
    const storedAlignment = runtime.store.get(
      'alignments',
      output.revisionId,
      runtimeRecordDecoders.alignments,
    );

    expect(output).toMatchObject({ materialId, model: 'local:small.en', needsReview: true });
    expect(saved).toEqual(output);
    expect(createdRevision).toMatchObject({
      id: output.revisionId,
      transcriptKind: 'transcription',
      status: 'needs_review',
    });
    expect(
      revision.segments.filter((segment) => segment.revisionId === output.revisionId),
    ).toHaveLength(1);
    expect(storedAlignment).toMatchObject({
      status: 'needs_review',
      method: 'acoustic_forced_alignment',
      provider: 'fixture-ctc',
      modelSha256: 'c'.repeat(64),
    });
    expect(storedAlignment?.segments[0]).toMatchObject({
      timeStartMs: 1000,
      timeEndMs: 1500,
      status: 'needs_review',
      confidence: 0.98,
      evidence: ['fixture_ctc_boundary'],
    });
    expect(storedAlignment?.segments[0]?.evidence).not.toContain('local_whisper_word_timestamps');
    expect(aligner.align).toHaveBeenCalledWith(
      expect.objectContaining({
        audioPath: join(runtime.dir, 'tmp', 'clip.wav'),
        audio: { mediaId: 'audio', durationMs: 4000, originalOffsetMs: 1000 },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(progress).toHaveBeenCalledWith(
      'local-acoustic-1',
      '英语声学对齐：fixture CTC',
      expect.any(String),
      1,
      2,
      undefined,
      'seconds',
    );
    expect(mocks.clipAudio).toHaveBeenCalledWith(
      runtime.dir,
      runtime.store.get('media', 'audio', runtimeRecordDecoders.media),
      1000,
      3000,
      'wav',
      expect.any(AbortSignal),
    );
    const revisionIds = revision.materialRevisions.map((item) => item.id);
    await expect(localTranscribe(runtime, job, progress, aligner)).resolves.toEqual(output);
    expect(
      runtime.store
        .read({ aggregate: 'material', id: materialId })
        .materialRevisions.map((item) => item.id),
    ).toEqual(revisionIds);
    expect(mocks.clipAudio).toHaveBeenCalledTimes(1);
    expect(aligner.align).toHaveBeenCalledTimes(1);
  });

  it('keeps the ASR resources until the asynchronous revision persistence finishes', async () => {
    const { job } = runningTask();
    const performanceWriteStarted = deferred<void>();
    const finishPerformanceWrite = deferred<void>();
    mocks.savePerformance.mockImplementationOnce(async () => {
      performanceWriteStarted.resolve();
      await finishPerformanceWrite.promise;
    });

    const task = localTranscribe(runtime, job, () => {}, ctcAligner());
    await performanceWriteStarted.promise;

    expect(mocks.workerShutdown).not.toHaveBeenCalled();
    expect(runtime.store.get('localInference', 'cpu')).toBeDefined();
    await expect(readFile(join(runtime.dir, 'tmp', 'clip.wav'))).resolves.toBeDefined();

    finishPerformanceWrite.resolve();
    const output = await task;

    expect(runtime.jobs.getCheckpoint(job.id, 'localTranscriptionOutput')).toEqual(output);
    expect(mocks.workerShutdown).toHaveBeenCalledOnce();
    expect(runtime.store.get('localInference', 'cpu')).toBeUndefined();
    await expect(readFile(join(runtime.dir, 'tmp', 'clip.wav'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('keeps ASR progress keys, labels, and units stable', async () => {
    const { job } = runningTask();
    const progress = vi.fn();
    const aligner = ctcAligner();
    aligner.prepareEmissions = vi.fn(async () => undefined);

    await localTranscribe(runtime, job, progress, aligner);

    expect(
      progress.mock.calls.map(([key, label, , , , unitLabel, unit]) => [
        key,
        label,
        unitLabel ?? null,
        unit ?? null,
      ]),
    ).toEqual([
      ['load-local-speech-model', '加载本地语音模型', '模型', 'count'],
      ['load-local-speech-model', '加载本地语音模型', '模型', 'count'],
      ['local-speech-transcription', '本地语音转写', null, 'seconds'],
      ['local-speech-transcription', '本地语音转写', null, 'seconds'],
      ['local-speech-transcription', '本地语音转写', null, 'seconds'],
      ['split-local-transcript', '整理识别文本', null, null],
      ['local-acoustic-alignment', '英语声学对齐', null, null],
      ['local-acoustic-1', '英语声学对齐：fixture CTC', null, 'seconds'],
      ['local-acoustic-result', '英语声学对齐完成', null, null],
      ['save-local-transcript', '保存待校对修订', null, null],
    ]);
  });

  it('drains an in-flight ASR request and releases both resource slots after cancellation', async () => {
    const { job } = runningTask();
    const requestStarted = deferred<AbortSignal>();
    let requestDrained = false;
    mocks.beforeRequest.mockImplementationOnce(
      (signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              requestDrained = true;
              resolve();
            },
            { once: true },
          );
          requestStarted.resolve(signal);
        }),
    );

    const task = localTranscribe(runtime, job, () => {}, ctcAligner());
    const requestSignal = await requestStarted.promise;
    runtime.jobs.stop(job.id);
    await expect(task).rejects.toThrow('任务执行权已失效');

    expect(requestSignal.aborted).toBe(true);
    expect(requestDrained).toBe(true);
    await expectResourcesReleased(job.id);
  });

  it('closes emissions, the worker, the clip, and both slots when cancellation interrupts preparation', async () => {
    const { job } = runningTask();
    const preparationStarted = deferred<void>();
    let preparationClosed = false;
    const aligner = ctcAligner();
    aligner.prepareEmissions = vi.fn(async ({ signal }: AcousticAlignmentPreparationInput) => {
      if (!signal) throw new Error('fixture preparation signal missing');
      await new Promise<void>((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            preparationClosed = true;
            resolve();
          },
          { once: true },
        );
        preparationStarted.resolve();
      });
    });

    const task = localTranscribe(runtime, job, () => {}, aligner);
    await preparationStarted.promise;
    runtime.jobs.stop(job.id);
    await expect(task).rejects.toThrow('任务执行权已失效');

    expect(preparationClosed).toBe(true);
    expect(aligner.align).not.toHaveBeenCalled();
    await expectResourcesReleased(job.id);
  });

  it('drains acoustic alignment and closes emissions when cancellation interrupts alignment', async () => {
    const { job } = runningTask();
    const alignmentStarted = deferred<AbortSignal>();
    let alignmentDrained = false;
    const aligner = ctcAligner();
    aligner.prepareEmissions = vi.fn(async () => undefined);
    aligner.align = vi.fn(
      (input: AcousticAlignmentInput) =>
        new Promise<AudioTextAlignmentResult>((_resolve, reject) => {
          const signal = input.signal!;
          signal.addEventListener(
            'abort',
            () => {
              alignmentDrained = true;
              reject(signal.reason);
            },
            { once: true },
          );
          alignmentStarted.resolve(signal);
        }),
    );
    const task = localTranscribe(runtime, job, () => {}, aligner);
    const alignmentSignal = await alignmentStarted.promise;
    runtime.jobs.stop(job.id);
    await expect(task).rejects.toThrow('任务执行权已失效');

    expect(alignmentSignal.aborted).toBe(true);
    expect(alignmentDrained).toBe(true);
    expect(aligner.prepareEmissions).toHaveBeenCalledOnce();
    await expectResourcesReleased(job.id);
  });

  it('waits for failed emissions cleanup when alignment fails', async () => {
    const { job } = runningTask();
    let emissionsClosed = false;
    const aligner = ctcAligner();
    aligner.prepareEmissions = vi.fn(async () => {
      try {
        throw new Error('fixture emissions failure');
      } finally {
        emissionsClosed = true;
      }
    });
    aligner.align = vi.fn(async () => {
      throw new Error('fixture alignment failure');
    });

    await expect(localTranscribe(runtime, job, () => {}, aligner)).rejects.toThrow(
      'fixture alignment failure',
    );

    expect(emissionsClosed).toBe(true);
    expect(aligner.align).toHaveBeenCalledOnce();
    expect(mocks.workerShutdown).toHaveBeenCalledOnce();
    await expect(readFile(join(runtime.dir, 'tmp', 'clip.wav'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(runtime.store.get('localInference', 'cpu')).toBeUndefined();
    expect(runtime.store.get('localInference', 'model:small.en')).toBeUndefined();
  });

  it('cleans the temporary clip and releases slots when the emissions cache probe fails', async () => {
    const { job } = runningTask();
    const aligner = ctcAligner();
    aligner.prepareEmissions = vi.fn(async () => undefined);
    aligner.hasPreparedEmissions = vi.fn(async () => {
      throw new Error('fixture cache probe failure');
    });

    await expect(localTranscribe(runtime, job, () => {}, aligner)).rejects.toThrow(
      'fixture cache probe failure',
    );

    await expect(readFile(join(runtime.dir, 'tmp', 'clip.wav'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(runtime.store.get('localInference', 'cpu')).toBeUndefined();
    expect(runtime.store.get('localInference', 'model:small.en')).toBeUndefined();
    expect(mocks.workerShutdown).not.toHaveBeenCalled();
  });

  it('starts text-independent acoustics before recognition returns and joins before alignment', async () => {
    const { job } = runningTask();
    const order: string[] = [];
    let complete: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const aligner = ctcAligner();
    const align = aligner.align;
    aligner.prepareEmissions = async (input) => {
      expect(await readFile(input.audioPath, 'utf8')).toBe('fixture clip');
      await ready;
      order.push('prepared');
    };
    mocks.beforeRequest.mockImplementationOnce(() => {
      order.push('recognize');
      complete();
    });
    aligner.align = async (input) => {
      order.push('align');
      return align(input);
    };
    await localTranscribe(runtime, job, () => {}, aligner);
    expect(order).toEqual(['recognize', 'prepared', 'align']);
  });

  it('uses the full recognition budget when acoustics are already cached', async () => {
    const { job } = runningTask();
    const aligner = ctcAligner();
    aligner.prepareEmissions = vi.fn();
    aligner.hasPreparedEmissions = vi.fn(async () => true);
    await localTranscribe(runtime, job, () => {}, aligner);
    expect(aligner.prepareEmissions).not.toHaveBeenCalled();
    expect(mocks.processThreads).toHaveBeenLastCalledWith(
      String(resolveLocalOcrCpuLayout().budget),
    );
  });

  it('keeps Whisper timestamps for non-English transcription', async () => {
    const { materialId, job } = runningTask({
      modelId: 'large-v3-turbo',
      language: 'zh',
      materialLanguage: 'zh',
      startMs: 1000,
      endMs: 3000,
    });
    const aligner = ctcAligner();
    const output = await localTranscribe(runtime, job, () => {}, aligner);
    const storedAlignment = runtime.store.get(
      'alignments',
      output.revisionId,
      runtimeRecordDecoders.alignments,
    );

    expect(output.materialId).toBe(materialId);
    expect(aligner.align).not.toHaveBeenCalled();
    expect(storedAlignment).toMatchObject({
      provider: 'faster-whisper:large-v3-turbo',
      method: 'timed_transcript_sequence',
      status: 'needs_review',
    });
    expect(storedAlignment?.segments[0]?.timeStartMs).toBeGreaterThanOrEqual(1000);
  });

  it('keeps English Whisper timestamps when the desktop alignment component is absent', async () => {
    runtime.desktop = true;
    vi.stubEnv('LISTENING_DESKTOP', '1');
    vi.stubEnv('LISTENING_CACHE_DIR', join(runtime.dir, 'Cache'));
    const { job } = runningTask();
    const aligner = ctcAligner();
    const output = await localTranscribe(runtime, job, () => {}, aligner);
    expect(aligner.align).not.toHaveBeenCalled();
    expect(
      runtime.store.get('alignments', output.revisionId, runtimeRecordDecoders.alignments),
    ).toMatchObject({ provider: 'faster-whisper:small.en', status: 'needs_review' });
  });

  it('rejects non-English recognition for an English material before alignment and revision save', async () => {
    const { materialId, job } = runningTask({ language: 'zh', modelId: 'large-v3-turbo' });
    const aligner = ctcAligner();
    await expect(localTranscribe(runtime, job, () => {}, aligner)).rejects.toThrow(
      '识别出的语言与英语材料不匹配',
    );
    expect(aligner.align).not.toHaveBeenCalled();
    expect(runtime.app.getMaterialDetail(materialId).revision?.transcriptKind).toBe('provided');
  });

  it.each([
    [{ invalid: true }, '检查点格式无效'],
    [
      {
        materialId: 'other-material',
        revisionId: 'revision',
        segmentCount: 1,
        model: 'local:small.en',
        needsReview: true,
      },
      '输入与已保存结果不一致',
    ],
  ])('rejects an invalid or mismatched saved output checkpoint', async (checkpoint, message) => {
    const { job } = runningTask();
    runtime.jobs.checkpoint(job.id, 'localTranscriptionOutput', checkpoint, job.runId);

    await expect(localTranscribe(runtime, job, () => {}, ctcAligner())).rejects.toThrow(message);
    expect(mocks.clipAudio).not.toHaveBeenCalled();
  });

  it('rolls the revision back if the output checkpoint cannot be saved', async () => {
    const { materialId, job } = runningTask();
    const aligner = ctcAligner();
    const before = runtime.store.read({ aggregate: 'material', id: materialId });
    const checkpoint = runtime.jobs.checkpoint.bind(runtime.jobs);
    vi.spyOn(runtime.jobs, 'checkpoint').mockImplementation((id, key, value, runId) => {
      if (key === 'localTranscriptionOutput') throw new Error('checkpoint fixture failure');
      checkpoint(id, key, value, runId);
    });

    await expect(localTranscribe(runtime, job, () => {}, aligner)).rejects.toThrow(
      'checkpoint fixture failure',
    );
    const after = runtime.store.read({ aggregate: 'material', id: materialId });
    expect(after.materialRevisions.map((revision) => revision.id)).toEqual(
      before.materialRevisions.map((revision) => revision.id),
    );
    expect(runtime.jobs.getCheckpoint(job.id, 'localTranscriptionOutput')).toBeUndefined();
  });
});
