import {
  defaultAudioProcessingConfig,
  type MaterialProcessingOptions,
  type TextProcessingConfig,
} from '@listening/contracts';
import { z } from 'zod';
import type { Runtime } from './runtime.js';
import { DomainError } from '@listening/domain';
import { runtimeRecordDecoders } from './record-codecs/index.js';
import { revisionMetadata } from './application-queries.js';
import { audioProcessingConfigSchema, readTextProcessingConfig } from './text-processing-config.js';

const maxSentenceWordsSchema = z.number().int().min(1).max(200);

export const materialProcessingOptionsSchema = z
  .object({
    splitOnCommas: z.boolean(),
    maxSentenceWords: maxSentenceWordsSchema,
    audio: audioProcessingConfigSchema.optional(),
  })
  .strict();

export function materialProcessingOptionsFromConfig(
  config: Pick<TextProcessingConfig, 'splitOnCommas' | 'maxSentenceWords' | 'audio'>,
): MaterialProcessingOptions {
  return materialProcessingOptionsSchema.parse({
    splitOnCommas: config.splitOnCommas,
    maxSentenceWords: config.maxSentenceWords ?? 25,
    audio: config.audio ?? defaultAudioProcessingConfig,
  });
}

/** Read exact revision settings, then ancestor settings, then the application fallback. */
export function readMaterialProcessingOptions(
  runtime: Runtime,
  revisionId?: string | null,
  fallbackConfig?: Pick<TextProcessingConfig, 'splitOnCommas' | 'maxSentenceWords' | 'audio'>,
): MaterialProcessingOptions {
  if (!revisionId)
    return materialProcessingOptionsFromConfig(fallbackConfig ?? readTextProcessingConfig(runtime));
  const options = readMaterialProcessingOptionsForRevisions(
    runtime,
    [revisionId],
    fallbackConfig,
  ).get(revisionId);
  if (!options) throw new DomainError('not_found', '文本版本不存在');
  return options;
}

/** Resolve a queue's distinct revision settings with one metadata query and shared ancestor reads. */
export function readMaterialProcessingOptionsForRevisions(
  runtime: Runtime,
  revisionIds: readonly string[],
  fallbackConfig?: Pick<TextProcessingConfig, 'splitOnCommas' | 'maxSentenceWords' | 'audio'>,
): Map<string, MaterialProcessingOptions> {
  return runtime.store.readTransaction(() => {
    const ids = [...new Set(revisionIds)];
    const result = new Map<string, MaterialProcessingOptions>();
    if (!ids.length) return result;
    const state = runtime.store.read({ aggregate: 'revisions', ids, metadataOnly: true });
    const revisions = new Map(state.materialRevisions.map((revision) => [revision.id, revision]));
    const storedOptions = new Map<string, MaterialProcessingOptions | undefined>();
    let fallback: MaterialProcessingOptions | undefined;
    for (const id of ids) {
      let revision = revisions.get(id);
      if (!revision) throw new DomainError('not_found', '文本版本不存在', { entityId: id });
      const visited = new Set<string>();
      let resolved: MaterialProcessingOptions | undefined;
      while (revision && !visited.has(revision.id)) {
        visited.add(revision.id);
        if (!storedOptions.has(revision.id)) {
          const saved = runtime.store.get(
            'materialProcessingOptions',
            revision.id,
            runtimeRecordDecoders.materialProcessingOptions,
          );
          storedOptions.set(
            revision.id,
            saved
              ? {
                  splitOnCommas: saved.splitOnCommas,
                  maxSentenceWords: saved.maxSentenceWords,
                  audio: saved.audio ?? defaultAudioProcessingConfig,
                }
              : undefined,
          );
        }
        resolved = storedOptions.get(revision.id);
        if (resolved) break;
        revision = revision.parentRevisionId ? revisions.get(revision.parentRevisionId) : undefined;
      }
      if (!resolved) {
        fallback ??= materialProcessingOptionsFromConfig(
          fallbackConfig ?? readTextProcessingConfig(runtime),
        );
        resolved = fallback;
      }
      result.set(id, structuredClone(resolved));
    }
    return result;
  });
}

export function resolveMaterialProcessingOptions(
  runtime: Runtime,
  revisionId: string | null | undefined,
  overrides?: MaterialProcessingOptions,
  fallbackConfig?: Pick<TextProcessingConfig, 'splitOnCommas' | 'maxSentenceWords' | 'audio'>,
): MaterialProcessingOptions {
  const base = readMaterialProcessingOptions(runtime, revisionId, fallbackConfig);
  if (!overrides) return base;
  return materialProcessingOptionsSchema.parse({
    ...base,
    ...overrides,
    audio: overrides.audio ?? base.audio,
  });
}

export function saveMaterialProcessingOptions(
  runtime: Runtime,
  revisionId: string,
  options: MaterialProcessingOptions,
): MaterialProcessingOptions {
  const revision = revisionMetadata(runtime, revisionId);
  if (!revision) throw new DomainError('not_found', '文本版本不存在，无法保存处理参数');
  const parsed = materialProcessingOptionsSchema.parse({
    ...options,
    audio: options.audio ?? defaultAudioProcessingConfig,
  });
  runtime.store.put('materialProcessingOptions', revisionId, parsed);
  return structuredClone(parsed);
}
