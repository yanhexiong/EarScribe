import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ModelFeatureSelection,
  ModelSettingsConfig,
  ModelProviderRecord,
} from '@listening/contracts';
import { defaultModelSettings, saveModelSettings, type Runtime } from '@listening/runtime';
import type {
  SpeechProvider,
  StructuredGenerationRequest,
  StructuredGenerationResult,
  SpeechTranscriptionInput,
} from '@listening/providers';
import type { WorkerSpeechProviderConfig, WorkerTextProviderConfig } from './worker-adapters.js';
import { defaultAdapters } from './worker-adapters.js';
import { JobRunner } from './runner.js';
import { createRuntimeForTest } from '../../../tests/helpers/derived-data.js';
import { providerCheckpointFingerprint } from './provider-checkpoint-key.js';

let runtime: Runtime | undefined;
let dataDir: string | undefined;

afterEach(async () => {
  runtime?.store.close();
  runtime = undefined;
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

function provider(
  id: string,
  protocol: ModelProviderRecord['protocol'],
  modelId: string,
  capabilities: ModelProviderRecord['models'][number]['capabilities'],
): ModelProviderRecord {
  return {
    id,
    name: `${id} fixture`,
    protocol,
    baseURL: `https://${id}.invalid/v1`,
    apiKey: `${id}-test-only-key`,
    ...(protocol === 'openai-chat' ? { structuredOutput: 'json_schema' as const } : {}),
    models: [{ id: modelId, capabilities }],
  };
}

function selection(providerId: string, model: string): ModelFeatureSelection {
  return { providerId, model };
}

function routingSettings(): ModelSettingsConfig {
  const settings = defaultModelSettings();
  const translation = provider('translation-provider', 'openai-responses', 'translation-model', [
    'text',
  ]);
  const cloze = provider('cloze-provider', 'anthropic-messages', 'cloze-model', ['text']);
  const summary = provider('summary-provider', 'openai-chat', 'summary-model', ['text']);
  const speech = provider('speech-provider', 'openai-audio', 'speech-model', ['speech']);
  settings.providers = [translation, cloze, summary, speech];
  settings.features = {
    defaultText: selection(translation.id, translation.models[0]!.id),
    translation: selection(translation.id, translation.models[0]!.id),
    cloze: selection(cloze.id, cloze.models[0]!.id),
    summary: selection(summary.id, summary.models[0]!.id),
    subtitleVision: null,
    speech: selection(speech.id, speech.models[0]!.id),
    tts: null,
  };
  return settings;
}

function addMaterial(target: Runtime, title: string, text: string, mediaId: string | null = null) {
  const created = target.app.createMaterial({
    title,
    mediaId,
    durationMs: 4000,
    initialText: text,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: 0,
        timeEndMs: 4000,
        alignmentStatus: 'manual',
      },
    ],
  });
  if (mediaId) target.app.publishRevision(created.revision!.id, created.revision!.version);
  return created;
}

async function addMedia(target: Runtime, root: string, id: string): Promise<void> {
  const filename = `${id}.wav`;
  await writeFile(join(root, 'media', filename), 'synthetic audio');
  target.store.put('media', id, {
    id,
    filename,
    originalName: filename,
    mimeType: 'audio/wav',
    durationMs: 4000,
    size: 15,
    sha256: 'b'.repeat(64),
    createdAt: new Date().toISOString(),
  });
}

describe('worker model feature routing', () => {
  it('routes translation, AI cloze, summary and speech through their v2 feature assignments', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'listening-feature-routing-'));
    runtime = await createRuntimeForTest(dataDir);
    saveModelSettings(dataDir, routingSettings());
    await addMedia(runtime, dataDir, 'routing-media');

    const textRoutes: WorkerTextProviderConfig[] = [];
    const speechRoutes: WorkerSpeechProviderConfig[] = [];
    const adapters = defaultAdapters(dataDir);
    adapters.text = vi.fn((config) => {
      textRoutes.push(config);
      const generateStructured = async (
        request: StructuredGenerationRequest,
      ): Promise<StructuredGenerationResult> => {
        if (request.purpose === 'translate_segment')
          return {
            data: { text: '猫在外面玩。' },
            model: config.model,
            responseId: null,
            finishReason: 'stop',
            usage: null,
          };
        if (request.purpose === 'cloze')
          return {
            data: { candidates: [{ answer: 'Cats', occurrence: 1 }] },
            model: config.model,
            responseId: null,
            finishReason: 'stop',
            usage: null,
          };
        if (request.purpose === 'error-summary') {
          const input = JSON.parse(request.input) as {
            current: Array<{ observation: { id: string } }>;
          };
          return {
            data: {
              summary: '本次听写中有一处错误。',
              evidenceIds: input.current.map((item) => item.observation.id),
            },
            model: config.model,
            responseId: null,
            finishReason: 'stop',
            usage: null,
          };
        }
        throw new Error(`Unexpected fake provider purpose: ${request.purpose}`);
      };
      return { kind: 'text' as const, generateStructured };
    });
    adapters.speech = vi.fn((config) => {
      speechRoutes.push(config);
      const fake: SpeechProvider = {
        kind: 'speech',
        async transcribe(_input: SpeechTranscriptionInput) {
          return {
            text: 'Fresh spoken words.',
            words: [],
            segments: [],
            hasWordTimestamps: false,
            model: config.model,
            usage: null,
          };
        },
      };
      return fake;
    });

    const runner = new JobRunner(runtime, adapters);

    const translationMaterial = addMaterial(runtime, 'Translation routing', 'Cats play outside.');
    const translationJob = runtime.jobs.enqueue('translate_segments', {
      revisionId: translationMaterial.revision!.id,
      scope: 'model',
    });
    await runner.runOnce();
    expect(runtime.jobs.get(translationJob.id)?.status).toBe('succeeded');
    expect(textRoutes.at(-1)).toMatchObject({
      protocol: 'openai-responses',
      baseURL: 'https://translation-provider.invalid/v1',
      model: 'translation-model',
    });

    const clozeMaterial = addMaterial(
      runtime,
      'Cloze routing',
      'Cats play outside.',
      'routing-media',
    );
    const clozeJob = runtime.jobs.enqueue('generate', {
      materialId: clozeMaterial.material.id,
      useAI: true,
      ratio: 0.2,
    });
    await runner.runOnce();
    expect(runtime.jobs.get(clozeJob.id)?.status).toBe('succeeded');
    expect(textRoutes.at(-1)).toMatchObject({
      protocol: 'anthropic-messages',
      baseURL: 'https://cloze-provider.invalid/v1',
      model: 'cloze-model',
    });

    const summaryMaterial = addMaterial(
      runtime,
      'Summary routing',
      'Dogs chase balls.',
      'routing-media',
    );
    const summarySegment = summaryMaterial.segments[0]!;
    const draft = runtime.app.createExerciseDraft({
      materialId: summaryMaterial.material.id,
      materialRevisionId: summaryMaterial.revision!.id,
      title: 'Summary routing exercise',
      segmentIds: [summarySegment.id],
      blanks: [{ segmentId: summarySegment.id, startOffset: 0, endOffset: 4 }],
    });
    runtime.app.publishExerciseVersion(draft.exerciseVersion.id, draft.exerciseVersion.version);
    const session = runtime.app.startSession(draft.exerciseVersion.id);
    runtime.app.submitAttempt({
      sessionId: session.session.id,
      segmentId: summarySegment.id,
      submissionId: 'feature-routing-summary-attempt',
      answersByBlank: { [draft.exerciseVersion.blankIds[0]!]: 'Cats' },
    });
    const summaryJob = runtime.jobs.enqueue('error_summary', { sessionId: session.session.id });
    await runner.runOnce();
    expect(runtime.jobs.get(summaryJob.id)?.status).toBe('succeeded');
    expect(textRoutes.at(-1)).toMatchObject({
      protocol: 'openai-chat',
      baseURL: 'https://summary-provider.invalid/v1',
      model: 'summary-model',
    });

    const speechAudioPath = join(dataDir, 'media', 'speech-routing.wav');
    const audioBytes = Buffer.from('synthetic audio for a mocked transcriber');
    await writeFile(speechAudioPath, audioBytes);
    runtime.store.put('media', 'speech-routing-media', {
      id: 'speech-routing-media',
      filename: 'speech-routing.wav',
      originalName: 'speech-routing.wav',
      mimeType: 'audio/wav',
      durationMs: 4000,
      size: audioBytes.byteLength,
      sha256: 'a'.repeat(64),
      createdAt: new Date().toISOString(),
    });
    const speechMaterial = addMaterial(
      runtime,
      'Speech routing',
      'The original sentence.',
      'speech-routing-media',
    );
    adapters.clipAudio = async (clipDir) => {
      const clipPath = join(clipDir, 'tmp', 'speech-routing-clip.mp3');
      await mkdir(join(clipDir, 'tmp'), { recursive: true });
      await writeFile(clipPath, 'synthetic clipped audio');
      return { path: clipPath, offsetMs: 0 };
    };
    const speechJob = runtime.jobs.enqueue('transcribe_excerpt', {
      materialId: speechMaterial.material.id,
      materialRevisionId: speechMaterial.revision!.id,
      segmentIds: [speechMaterial.segments[0]!.id],
      startMs: 0,
      endMs: 4000,
    });
    await runner.runOnce();
    expect(runtime.jobs.get(speechJob.id)?.status).toBe('succeeded');
    expect(speechRoutes).toHaveLength(1);
    expect(speechRoutes[0]).toMatchObject({
      protocol: 'openai-audio',
      baseURL: 'https://speech-provider.invalid/v1',
      model: 'speech-model',
    });
  });

  it('invalidates provider-bound checkpoints when protocol, base URL, or model changes', () => {
    const identity = {
      protocol: 'openai-chat' as const,
      baseURL: 'https://provider.invalid/v1',
      model: 'model-a',
    };
    const original = providerCheckpointFingerprint(identity);

    expect(providerCheckpointFingerprint(identity)).toBe(original);
    expect(providerCheckpointFingerprint({ ...identity, protocol: 'openai-responses' })).not.toBe(
      original,
    );
    expect(
      providerCheckpointFingerprint({ ...identity, baseURL: 'https://other.invalid/v1' }),
    ).not.toBe(original);
    expect(providerCheckpointFingerprint({ ...identity, model: 'model-b' })).not.toBe(original);
  });
});
