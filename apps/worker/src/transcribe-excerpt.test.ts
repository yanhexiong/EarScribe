import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProviderError, type SpeechProvider } from '@listening/providers';
import { type Runtime, type StoredMedia } from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
import { defaultAdapters, JobRunner } from './runner.js';

describe('selected audio transcription preview worker', () => {
  let runtime: Runtime;
  let dir: string;
  let material: ReturnType<Runtime['app']['createMaterial']>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'listening-transcribe-excerpt-worker-'));
    runtime = await createRuntime(dir);
    configureTestModels(dir, { speech: { apiKey: 'fake-key', model: 'configured-asr' } });
    runtime.store.put('media', 'preview-media', {
      id: 'preview-media',
      filename: 'unused.wav',
      originalName: 'unused.wav',
      mimeType: 'audio/wav',
      durationMs: 12_000,
      size: 0,
      sha256: '1'.repeat(64),
      createdAt: new Date().toISOString(),
    });
    const sentences = ['The first sentence.', 'The second sentence.', 'The third sentence.'];
    let offset = 0;
    const initialSegments = sentences.map((text) => {
      const start = offset;
      offset += text.length + 1;
      return {
        text,
        textStartOffset: start,
        textEndOffset: start + text.length,
        timeStartMs: null,
        timeEndMs: null,
        alignmentStatus: 'unmatched' as const,
      };
    });
    material = runtime.app.createMaterial({
      title: 'Excerpt fixture',
      mediaId: 'preview-media',
      durationMs: 12_000,
      initialText: sentences.join(' '),
      initialSegments,
    });
  });

  afterEach(async () => {
    runtime.store.close();
    await rm(dir, { recursive: true, force: true });
  });

  function enqueue(segmentIds = material.segments.slice(1, 3).map((segment) => segment.id)) {
    return runtime.jobs.enqueueTranscribeExcerpt({
      materialId: material.material.id,
      materialRevisionId: material.revision!.id,
      segmentIds,
      startMs: 2200,
      endMs: 7900,
    });
  }

  function mockedClip() {
    const bytes = Buffer.from('only the selected audio excerpt');
    const path = join(dir, 'tmp', 'excerpt-test.mp3');
    const clipAudio = vi.fn(
      async (_dataDir: string, _media: StoredMedia, startMs: number, _endMs: number) => {
        await writeFile(path, bytes);
        return { path, offsetMs: startMs };
      },
    );
    return { clipAudio, bytes, path };
  }

  it('uses the requested clip and returns an ASR candidate without editing the material', async () => {
    const before = runtime.app.getMaterialDetail(material.material.id);
    const job = enqueue();
    const clip = mockedClip();
    const transcription = {
      text: 'The corrected second and third sentences.',
      words: [],
      segments: [],
      hasWordTimestamps: false,
      model: 'fake-asr-v2',
      usage: null,
    };
    const speech: SpeechProvider = {
      kind: 'speech',
      transcribe: vi.fn().mockResolvedValue(transcription),
    };
    const adapters = defaultAdapters(dir);
    adapters.clipAudio = clip.clipAudio as typeof adapters.clipAudio;
    adapters.speech = vi.fn(() => speech);

    await new JobRunner(runtime, adapters).runOnce();

    const done = runtime.jobs.get(job.id)!;
    expect(done.status).toBe('succeeded');
    expect(done.output).toEqual({
      materialId: material.material.id,
      revisionId: material.revision!.id,
      segmentIds: material.segments.slice(1, 3).map((segment) => segment.id),
      startMs: 2200,
      endMs: 7900,
      text: transcription.text,
      model: transcription.model,
    });
    expect(clip.clipAudio).toHaveBeenCalledWith(
      dir,
      expect.objectContaining({ id: 'preview-media' }),
      2200,
      7900,
    );
    const speechInput = vi.mocked(speech.transcribe).mock.calls[0]![0];
    expect(Buffer.from(speechInput.audio)).toEqual(clip.bytes);
    expect(speechInput).toMatchObject({ language: 'en', contentType: 'audio/mpeg' });
    expect(
      runtime.jobs.get(job.id)?.progress?.steps.map((step) => [step.key, step.status]),
    ).toEqual([
      ['validate-excerpt', 'completed'],
      ['clip-excerpt', 'completed'],
      ['speech-transcription', 'completed'],
      ['save-candidate', 'completed'],
    ]);
    expect(await readFile(clip.path).catch(() => null)).toBeNull();
    const after = runtime.app.getMaterialDetail(material.material.id);
    expect(after.revision?.id).toBe(before.revision?.id);
    expect(after.segments).toEqual(before.segments);
  });

  it('fails the task when ASR fails and leaves the revision untouched', async () => {
    const before = runtime.app.getMaterialDetail(material.material.id);
    const job = enqueue();
    const clip = mockedClip();
    const speech: SpeechProvider = {
      kind: 'speech',
      transcribe: vi.fn().mockRejectedValue(new ProviderError('http', 'ASR returned an error')),
    };
    const adapters = defaultAdapters(dir);
    adapters.clipAudio = clip.clipAudio as typeof adapters.clipAudio;
    adapters.speech = vi.fn(() => speech);

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)).toMatchObject({
      status: 'failed',
      error: 'ASR returned an error',
    });
    expect(
      runtime.jobs.get(job.id)?.progress?.steps.map((step) => [step.key, step.status]),
    ).toEqual([
      ['validate-excerpt', 'completed'],
      ['clip-excerpt', 'completed'],
      ['speech-transcription', 'failed'],
    ]);
    expect(runtime.jobs.get(job.id)?.output).toBeUndefined();
    expect(await readFile(clip.path).catch(() => null)).toBeNull();
    const after = runtime.app.getMaterialDetail(material.material.id);
    expect(after.revision?.id).toBe(before.revision?.id);
    expect(after.segments).toEqual(before.segments);
  });

  it('reuses a checkpointed candidate for the same task input', async () => {
    const job = enqueue();
    const output = {
      materialId: material.material.id,
      revisionId: material.revision!.id,
      segmentIds: material.segments.slice(1, 3).map((segment) => segment.id),
      startMs: 2200,
      endMs: 7900,
      text: 'Previously recognized candidate.',
      model: 'fake-asr-v2',
    };
    runtime.jobs.checkpoint(job.id, 'transcribeExcerptOutput', output);
    const clip = mockedClip();
    const speech: SpeechProvider = {
      kind: 'speech',
      transcribe: vi.fn(),
    };
    const adapters = defaultAdapters(dir);
    adapters.clipAudio = clip.clipAudio as typeof adapters.clipAudio;
    adapters.speech = vi.fn(() => speech);

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)).toMatchObject({ status: 'succeeded', output });
    expect(clip.clipAudio).not.toHaveBeenCalled();
    expect(speech.transcribe).not.toHaveBeenCalled();
    expect(runtime.jobs.get(job.id)?.progress?.steps).toMatchObject([
      { key: 'restore-candidate', status: 'completed' },
    ]);
  });

  it('reports the running ASR stage without inventing a percentage, then completes each step', async () => {
    const job = enqueue();
    const clip = mockedClip();
    const transcription = {
      text: 'Recognized after the provider responds.',
      words: [],
      segments: [],
      hasWordTimestamps: false,
      model: 'fake-asr-v2',
      usage: null,
    };
    let resolveTranscription!: (result: Awaited<ReturnType<SpeechProvider['transcribe']>>) => void;
    const pendingResponse = new Promise<Awaited<ReturnType<SpeechProvider['transcribe']>>>(
      (resolve) => {
        resolveTranscription = resolve;
      },
    );
    const speech: SpeechProvider = {
      kind: 'speech',
      transcribe: vi.fn(() => pendingResponse),
    };
    const adapters = defaultAdapters(dir);
    adapters.clipAudio = clip.clipAudio as typeof adapters.clipAudio;
    adapters.speech = vi.fn(() => speech);
    const running = new JobRunner(runtime, adapters).runOnce();

    await vi.waitFor(() => {
      const task = runtime.jobs.get(job.id)!;
      expect(task.status).toBe('running');
      expect(task.progress?.currentStepKey).toBe('speech-transcription');
    });
    const inFlight = runtime.jobs.get(job.id)!.progress!;
    expect(inFlight.steps.at(-1)).toMatchObject({
      key: 'speech-transcription',
      status: 'running',
      label: '语音识别模型处理中',
    });
    expect(inFlight.steps.at(-1)).not.toHaveProperty('measuredProgress');
    expect(inFlight.steps.at(-1)).not.toHaveProperty('completedUnits');

    resolveTranscription(transcription);
    await running;

    const completed = runtime.jobs.get(job.id)!;
    expect(completed.status).toBe('succeeded');
    expect(completed.progress?.steps.map((step) => [step.key, step.status])).toEqual([
      ['validate-excerpt', 'completed'],
      ['clip-excerpt', 'completed'],
      ['speech-transcription', 'completed'],
      ['save-candidate', 'completed'],
    ]);
  });

  it('rejects non-contiguous targets before calling the clipper or provider', async () => {
    const job = enqueue([material.segments[0]!.id, material.segments[2]!.id]);
    const clip = mockedClip();
    const speech: SpeechProvider = {
      kind: 'speech',
      transcribe: vi.fn(),
    };
    const adapters = defaultAdapters(dir);
    adapters.clipAudio = clip.clipAudio as typeof adapters.clipAudio;
    adapters.speech = vi.fn(() => speech);

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)).toMatchObject({ status: 'failed' });
    expect(clip.clipAudio).not.toHaveBeenCalled();
    expect(speech.transcribe).not.toHaveBeenCalled();
  });
});
