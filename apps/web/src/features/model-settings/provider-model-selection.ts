import {
  protocolCapabilities,
  type FetchedModelRecord,
  type ModelProviderProtocol,
  type ModelRecord,
} from '@listening/contracts';

export const modelFilters = [
  'recommended',
  'text',
  'multimodal',
  'asr',
  'tts',
  'unknown',
  'unsupported',
] as const;
export type ModelFilter = (typeof modelFilters)[number];

export function matchesModelFilter(model: FetchedModelRecord, filter: ModelFilter): boolean {
  if (filter === 'unsupported') return !model.supported;
  if (filter === 'recommended') return model.supported && model.category !== 'unknown';
  return model.category === filter;
}

export function selectedCatalogModels(
  models: readonly FetchedModelRecord[],
  selected: ReadonlySet<string>,
  existing: ReadonlySet<string>,
): ModelRecord[] {
  return models
    .filter((model) => model.supported && selected.has(model.id) && !existing.has(model.id))
    .map(({ id, label, protocol, capabilities, voice }) => ({
      id,
      ...(label ? { label } : {}),
      ...(protocol ? { protocol } : {}),
      ...(voice ? { voice } : {}),
      capabilities: [...capabilities],
    }));
}

export function modelAtProtocol<T extends ModelRecord>(
  model: T,
  current: ModelProviderProtocol,
  next: ModelProviderProtocol,
): T {
  if (current === next) return model;
  const allowed = protocolCapabilities(next);
  const transferable = model.capabilities.filter((capability) => allowed.includes(capability));
  const capabilities = transferable.length ? transferable : [allowed[0]!];
  const result = {
    ...model,
    protocol: next,
    structuredOutput: next === 'openai-chat' ? model.structuredOutput : undefined,
    capabilities,
  };
  if (next !== 'openai-speech' && result.voice !== undefined) result.voice = undefined;
  return result;
}
