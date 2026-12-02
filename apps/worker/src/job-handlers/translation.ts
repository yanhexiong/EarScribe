import { resolveFeatureModel, translationGenerateSchema } from '@listening/runtime';
import type { JobHandler } from '../job-handler.js';
import { translateSegments } from '../translate-segments.js';

export const runTranslation: JobHandler = (context) => {
  const { runtime, job, adapters } = context;
  const config = resolveFeatureModel(runtime.dir, 'translation').legacyConfig;
  return translateSegments(
    runtime,
    job,
    String(job.input.revisionId),
    translationGenerateSchema.parse({
      scope: job.input.scope,
      includeExcluded: job.input.includeExcluded,
      ...(job.input.segmentIds ? { segmentIds: job.input.segmentIds } : {}),
    }),
    adapters.text(config),
    (done, total) =>
      context.progress('translate', '翻译句子', {
        completedUnits: done,
        totalUnits: total,
        unit: 'count',
        unitLabel: '句',
        detail: `${done} / ${total} 句`,
      }),
    config,
  );
};
