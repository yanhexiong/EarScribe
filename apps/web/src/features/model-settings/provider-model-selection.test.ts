import { describe, expect, it } from 'vitest';
import type { FetchedModelRecord, ModelRecord } from '@listening/contracts';
import {
  matchesModelFilter,
  modelAtProtocol,
  modelFilters,
  selectedCatalogModels,
} from './provider-model-selection';

const catalog: FetchedModelRecord[] = [
  {
    id: 'chat',
    category: 'text',
    protocol: 'openai-chat',
    capabilities: ['text'],
    supported: true,
    inferred: true,
  },
  {
    id: 'vision',
    label: 'Multimodal',
    category: 'multimodal',
    protocol: 'openai-responses',
    capabilities: ['text', 'vision'],
    supported: true,
    inferred: true,
  },
  {
    id: 'sensevoice',
    category: 'asr',
    protocol: 'openai-audio',
    capabilities: ['speech'],
    supported: true,
    inferred: true,
  },
  { id: 'opaque', category: 'unknown', capabilities: [], supported: true, inferred: true },
  {
    id: 'cosyvoice',
    category: 'tts',
    protocol: 'openai-speech',
    capabilities: ['tts'],
    voice: 'cosyvoice:alex',
    supported: true,
    inferred: true,
  },
  { id: 'bge', category: 'embedding', capabilities: [], supported: false, inferred: true },
];

describe('provider model selection', () => {
  it('separates the recommended models, each supported category, and models needing review', () => {
    expect(
      modelFilters.map((filter) =>
        catalog.filter((item) => matchesModelFilter(item, filter)).map((item) => item.id),
      ),
    ).toEqual([
      ['chat', 'vision', 'sensevoice', 'cosyvoice'],
      ['chat'],
      ['vision'],
      ['sensevoice'],
      ['cosyvoice'],
      ['opaque'],
      ['bge'],
    ]);
  });

  it('keeps wire protocols and capabilities when importing selections and skips unsupported or duplicate IDs', () => {
    const selected = new Set(catalog.map((item) => item.id));
    expect(selectedCatalogModels(catalog, selected, new Set(['chat']))).toEqual([
      {
        id: 'vision',
        label: 'Multimodal',
        protocol: 'openai-responses',
        capabilities: ['text', 'vision'],
      },
      { id: 'sensevoice', protocol: 'openai-audio', capabilities: ['speech'] },
      { id: 'opaque', capabilities: [] },
      {
        id: 'cosyvoice',
        protocol: 'openai-speech',
        capabilities: ['tts'],
        voice: 'cosyvoice:alex',
      },
    ]);
  });

  it('changes one model transport, resetting capabilities only when the new protocol requires it', () => {
    const model: ModelRecord = {
      id: 'manual',
      structuredOutput: 'prompt',
      capabilities: ['text', 'vision'],
    };
    expect(modelAtProtocol(model, 'openai-chat', 'openai-chat')).toBe(model);
    expect(modelAtProtocol(model, 'openai-chat', 'openai-responses')).toEqual({
      id: 'manual',
      protocol: 'openai-responses',
      structuredOutput: undefined,
      capabilities: ['text', 'vision'],
    });
    const audio = modelAtProtocol(model, 'openai-chat', 'openai-audio');
    expect(audio).toEqual({
      id: 'manual',
      protocol: 'openai-audio',
      structuredOutput: undefined,
      capabilities: ['speech'],
    });
    expect(modelAtProtocol(audio, 'openai-audio', 'anthropic-messages')).toEqual({
      id: 'manual',
      protocol: 'anthropic-messages',
      structuredOutput: undefined,
      capabilities: ['text'],
    });
    const tts = modelAtProtocol(audio, 'openai-audio', 'openai-speech');
    expect(tts.capabilities).toEqual(['tts']);
    expect(
      modelAtProtocol({ ...tts, voice: 'nova' }, 'openai-speech', 'openai-chat').voice,
    ).toBeUndefined();
  });
});
