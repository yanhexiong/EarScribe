import type { TextProvider } from '@listening/providers';
import { featureModelStatus, resolveFeatureModel } from '@listening/runtime';
import { translateSegments } from './translate-segments.js';
import type { LibraryExportContext } from './library-export-context.js';
import type { WorkerTextProviderConfig } from './worker-adapters.js';

export async function translateMissingExportSegments(
  context: LibraryExportContext,
  provider: (config: WorkerTextProviderConfig) => TextProvider,
): Promise<void> {
  const translation = context.options.translation;
  const modelStatus = featureModelStatus(context.runtime.dir, 'translation');
  if (translation.include === 'none' || translation.missing !== 'model' || !modelStatus.configured)
    return;
  const config = resolveFeatureModel(context.runtime.dir, 'translation').legacyConfig;

  const segmentIdsByRevision = new Map<string, Set<string>>();
  for (const sentence of context.parts.flatMap((part) => part.sentences)) {
    const ids = segmentIdsByRevision.get(sentence.segment.revisionId) ?? new Set<string>();
    ids.add(sentence.segment.id);
    segmentIdsByRevision.set(sentence.segment.revisionId, ids);
  }
  for (const [revisionId, ids] of segmentIdsByRevision) {
    context.progress('translation', '补全中文翻译');
    const translated = await translateSegments(
      context.runtime,
      context.job,
      revisionId,
      { scope: 'missing', segmentIds: [...ids] },
      provider(config),
      (done, total) => context.progress('translation', '补全中文翻译', `${done} / ${total} 句`),
      config,
    );
    context.record.warnings.push(...translated.warnings);
  }
}

export function populateExportTranslations(context: LibraryExportContext): void {
  const sentences = context.parts.flatMap((part) => part.sentences);
  const translatedState = context.runtime.store.read({
    aggregate: 'revisions',
    ids: [...new Set(sentences.map((sentence) => sentence.segment.revisionId))],
  });
  const translations = new Map(
    (translatedState.translations ?? []).map((translation) => [
      JSON.stringify([translation.revisionId, translation.segmentId]),
      translation.text,
    ]),
  );
  for (const sentence of sentences)
    sentence.translation =
      translations.get(JSON.stringify([sentence.segment.revisionId, sentence.segment.id])) ?? null;
}
