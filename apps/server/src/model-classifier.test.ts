import { describe, expect, it } from 'vitest';
import {
  siliconFlowCatalog,
  siliconFlowModelIds,
} from '../../../tests/fixtures/mixed-provider-catalog.js';
import { classifyModelCatalog } from './model-classifier.js';

describe('classifyModelCatalog', () => {
  it('classifies the mixed SiliconFlow catalog even when the API returns only model IDs', () => {
    const models = classifyModelCatalog(siliconFlowCatalog, 'openai-chat');
    expect(models.map((model) => model.id)).toEqual(siliconFlowModelIds);
    expect(
      models.map(({ category, supported, protocol, capabilities }) => [
        category,
        supported,
        protocol,
        capabilities,
      ]),
    ).toEqual([
      ['text', true, 'openai-chat', ['text']],
      ['multimodal', true, 'openai-chat', ['text', 'vision']],
      ['asr', true, 'openai-audio', ['speech']],
      ['tts', true, 'openai-speech', ['tts']],
      ['embedding', false, undefined, []],
      ['rerank', false, undefined, []],
      ['image_gen', false, undefined, []],
      ['video_gen', false, undefined, []],
    ]);
    expect(models.every((model) => model.inferred && model.reason === 'model_id')).toBe(true);
  });

  it('checks OpenAI specialized families before general dialogue name prefixes', () => {
    const models = classifyModelCatalog(
      {
        data: [
          { id: 'gpt-4o-mini-tts' },
          { id: 'gpt-4o-transcribe' },
          { id: 'whisper-1' },
          { id: 'gpt-4o-mini' },
          { id: 'gpt-image-1' },
          { id: 'text-embedding-3-small' },
          { id: 'gpt-realtime-transcribe', type: 'asr' },
          { id: 'gpt-4o-audio-preview' },
          { id: 'unregistered-v3' },
        ],
      },
      'openai-responses',
    );
    expect(models.map(({ category, protocol }) => [category, protocol])).toEqual([
      ['tts', 'openai-speech'],
      ['asr', 'openai-audio'],
      ['asr', 'openai-audio'],
      ['multimodal', 'openai-responses'],
      ['image_gen', undefined],
      ['embedding', undefined],
      ['unknown', undefined],
      ['unknown', undefined],
      ['unknown', undefined],
    ]);
    expect(models.slice(-3)).toMatchObject([
      { supported: true, capabilities: [], reason: 'specialized_endpoint' },
      { supported: true, capabilities: [], reason: 'specialized_endpoint' },
      { supported: true, capabilities: [], reason: 'needs_review' },
    ]);
  });

  it.each([
    'FunAudioLLM/CosyVoice2-0.5B',
    'fnlp/MOSS-TTSD-v0.5',
    'fnlp/MOSS-TTS',
    'IndexTeam/IndexTTS-2',
    'fishaudio/fish-speech-1.5',
    'fishaudio/s1-mini',
    'RVC-Boss/GPT-SoVITS',
    'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign',
    'MiniMax-Speech-02-hd',
    'gpt-4o-mini-tts',
    'tts-1-hd',
    'canopylabs/orpheus-3b-0.1-ft',
    'hexgrad/Kokoro-82M',
    'gateway/step-audio-tts',
    'vendor/glm-tts',
    'gateway/doubao-tts',
  ])('recognizes the TTS family in %s', (id) => {
    const [model] = classifyModelCatalog({ data: [{ id }] }, 'openai-responses');
    expect(model).toMatchObject({
      id,
      category: 'tts',
      supported: true,
      protocol: 'openai-speech',
      capabilities: ['tts'],
    });
    expect(model?.voice).toBe(id.includes('CosyVoice') ? `${id}:alex` : undefined);
  });

  it('distinguishes speech recognition variants and text models on a TTS-default gateway', () => {
    expect(
      classifyModelCatalog(
        { data: [{ id: 'microsoft/VibeVoice-ASR' }, { id: 'Qwen/Qwen3-8B' }] },
        'openai-speech',
      ),
    ).toMatchObject([
      { category: 'asr', protocol: 'openai-audio' },
      { category: 'text', protocol: 'openai-chat' },
    ]);
  });

  it('uses explicit tasks, output types, and modalities ahead of name hints', () => {
    const models = classifyModelCatalog(
      {
        data: [
          { id: 'gpt-4o-gateway', type: 'audio', sub_type: 'SpeechToText' },
          { id: 'gpt-4o-proxy', task: 'text-to-speech' },
          { id: 'unknown-image-reader', type: 'image', pipeline_tag: 'visual-question-answering' },
          {
            id: 'deepseek-opaque',
            input_modalities: ['text', 'image'],
            output_modalities: ['text'],
          },
          {
            id: 'meta-llama/third-party-id',
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
          },
          { id: 'qwen-service', architecture: { modality: 'text+image->video' } },
          {
            id: 'relabelled',
            architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
          },
          { id: 'rendered', type: 'image' },
          { id: 'opaque1', type: 'embedding' },
          { id: 'opaque2', capabilities: { reranking: true, vision: false } },
          { id: 'opaque3', capabilities: ['text', 'image'] },
          { id: 'deepseek-multimodal-disabled', capabilities: { text: true, vision: false } },
        ],
      },
      'openai-chat',
    );
    expect(models.map((model) => model.category)).toEqual([
      'asr',
      'tts',
      'multimodal',
      'multimodal',
      'multimodal',
      'video_gen',
      'asr',
      'image_gen',
      'embedding',
      'rerank',
      'multimodal',
      'text',
    ]);
    expect(models.every((model) => model.reason === 'catalog_metadata')).toBe(true);
    expect(
      models
        .filter((model) => !model.supported)
        .every((model) => !model.capabilities.length && !model.protocol),
    ).toBe(true);
  });

  it('reads compatible catalog envelopes and suggests a dialogue protocol for known chat models', () => {
    expect(
      classifyModelCatalog(
        {
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini Flash' },
            { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
            { name: 'qwen2.5:7b', model: 'qwen2.5:7b' },
          ],
        },
        'openai-audio',
      ),
    ).toMatchObject([
      {
        id: 'gemini-2.5-flash',
        label: 'Gemini Flash',
        category: 'multimodal',
        protocol: 'openai-chat',
      },
      { id: 'text-embedding-004', category: 'embedding', supported: false },
      { id: 'qwen2.5:7b', category: 'text', protocol: 'openai-chat' },
    ]);
    expect(
      classifyModelCatalog({ data: [{ id: 'claude-sonnet-4-6' }] }, 'anthropic-messages'),
    ).toMatchObject([
      { category: 'multimodal', protocol: 'anthropic-messages', capabilities: ['text', 'vision'] },
    ]);
  });

  it('deduplicates IDs, ignores malformed entries, and drops credentials reflected by the catalog', () => {
    const key = 'fixture-credential';
    expect(
      classifyModelCatalog(
        {
          data: [
            null,
            { id: '' },
            { id: 3 },
            { id: 'deepseek-chat' },
            { id: 'deepseek-chat' },
            { id: key },
            { id: 'opaque', display_name: `invalid key ${key}` },
          ],
        },
        'openai-chat',
        [key],
      ),
    ).toMatchObject([{ id: 'deepseek-chat', category: 'text' }]);
    expect(classifyModelCatalog(null, 'openai-chat')).toEqual([]);
  });
});
