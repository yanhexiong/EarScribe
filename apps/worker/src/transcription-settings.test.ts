import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
import type { SpeechTranscriptionInput } from '@listening/providers';
import { JobRunner, defaultAdapters } from './runner.js';

it('transcribes a selected range in the requested language into a new revision, preserving the original', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'transcription-settings-'));
  const runtime = await createRuntime(dir);
  try {
    const sourceText = 'This original transcript stays unchanged.';
    const source = runtime.app.createMaterial({
      title: 'Range fixture',
      mediaId: 'media',
      durationMs: 4000,
      initialText: sourceText,
      initialSegments: [
        {
          text: sourceText,
          textStartOffset: 0,
          textEndOffset: sourceText.length,
          timeStartMs: 0,
          timeEndMs: 4000,
          alignmentStatus: 'manual',
        },
      ],
    });
    runtime.store.put('media', 'media', {
      id: 'media',
      filename: 'fixture.mp3',
      originalName: 'fixture.mp3',
      mimeType: 'audio/mpeg',
      durationMs: 4000,
      size: 4,
      sha256: '0'.repeat(64),
      createdAt: new Date().toISOString(),
    });
    configureTestModels(dir, {
      speech: {
        model: 'mock-speech',
        apiKey: 'fixture-only',
        baseURL: 'https://speech.invalid/v1',
      },
    });
    const adapters = defaultAdapters(dir);
    adapters.clipAudio = async () => {
      const path = join(dir, 'tmp', 'clip.mp3');
      await writeFile(path, 'mock');
      return { path, offsetMs: 1000 };
    };
    const transcribe = vi.fn(async (_input: SpeechTranscriptionInput) => ({
      text: 'Fresh draft.',
      words: [
        { word: 'Fresh', startMs: 0, endMs: 700, confidence: 0.9 },
        { word: 'draft', startMs: 800, endMs: 1500, confidence: 0.9 },
      ],
      segments: [],
      hasWordTimestamps: true,
      model: 'mock-speech',
      usage: null,
    }));
    adapters.speech = () => ({ kind: 'speech', transcribe });
    const job = runtime.jobs.enqueue('align', {
      materialId: source.material.id,
      materialRevisionId: source.revision?.id,
      transcribe: true,
      startMs: 1000,
      endMs: 3000,
      language: 'zh',
      chunkSeconds: 30,
      processingOptions: {
        splitOnCommas: false,
        maxSentenceWords: 25,
        audio: {
          enabled: false,
          minSilenceMs: 3000,
          noiseDb: -40,
          paddingMs: 200,
          defaultAction: 'keep',
        },
      },
    });
    await new JobRunner(runtime, adapters).runOnce();
    expect(runtime.jobs.getSummary(job.id)?.status, runtime.jobs.getSummary(job.id)?.error).toMatch(
      /succeeded|needs_review/u,
    );
    expect(transcribe).toHaveBeenCalledOnce();
    expect(transcribe.mock.calls[0]?.[0]).toMatchObject({ language: 'zh' });
    const result = runtime.app.getMaterialDetail(source.material.id);
    expect(result.revision?.id).not.toBe(source.revision?.id);
    expect(result.revision?.correctedText).toContain('Fresh draft.');
    expect(
      result.segments.every(
        (segment) =>
          segment.timeStartMs !== null &&
          segment.timeStartMs >= 1000 &&
          segment.timeEndMs !== null &&
          segment.timeEndMs <= 3000,
      ),
    ).toBe(true);
    expect(
      runtime.store
        .read({ aggregate: 'revision', id: source.revision!.id })
        .materialRevisions.find((revision) => revision.id === source.revision?.id)?.correctedText,
    ).toBe(sourceText);
  } finally {
    runtime.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
