import {
  cloneRevisionAlignment,
  readMaterialProcessingOptions,
  reconcileRevisionAlignment,
  revisionMetadata,
  translationImportOptionsSchema,
} from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { body, failure, params, query } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import * as v from './validation.js';
import { z } from 'zod';
import { enqueueTranslationImport } from './acquisition-translation.js';

export function registerMaterialRevisionRoutes(
  route: RouteRegistrar,
  context: ServerContext,
): void {
  const { app } = context.runtime;
  const autosave = (request: Parameters<Parameters<RouteRegistrar>[2]>[0]) => {
    const input = autosaveInput.parse(body(request));
    const revisionId = params(request).id;
    return context.runtime.store.transaction(() => {
      const previousSegments = context.runtime.store.read({
        aggregate: 'revision',
        id: revisionId,
      }).segments;
      const result = app.autosaveRevision(revisionId, input.expectedVersion, input);
      if (result.forked) {
        cloneRevisionAlignment(
          context.runtime,
          revisionId,
          result.revision.id,
          new Map(Object.entries(result.segmentIdMap)),
        );
      } else {
        reconcileRevisionAlignment(context.runtime, revisionId, previousSegments);
      }
      return result;
    });
  };
  route('POST', '/materials/:id/revisions', (request) => {
    const input = v.revision
      .extend({
        keepTranslations: z.boolean().default(true),
        translation: translationImportOptionsSchema.optional(),
      })
      .parse(body(request));
    const { keepTranslations, translation, ...revisionInput } = input;
    return context.runtime.store.transaction(() => {
      const revision = app.createRevision(params(request).id, {
        ...revisionInput,
        keepTranslations,
      });
      const translationJobId = translation
        ? enqueueTranslationImport(context.runtime, revision.id, translation)
        : undefined;
      return translationJobId ? { ...revision, translationJobId } : revision;
    });
  });
  route('PATCH', '/revisions/:id', (request) => {
    const input = v.revisionUpdate.parse(body(request));
    const revisionId = params(request).id;
    return context.runtime.store.transaction(() => {
      const previous = context.runtime.store.read({ aggregate: 'revision', id: revisionId });
      const revision = app.updateRevision(revisionId, input.expectedVersion, input);
      reconcileRevisionAlignment(context.runtime, revisionId, previous.segments);
      return revision;
    });
  });
  route('POST', '/revisions/:id/autosave', autosave);
  route('PATCH', '/revisions/:id/autosave', autosave);
  route('POST', '/revisions/:id/publish', (request) =>
    app.publishRevision(params(request).id, v.version.parse(body(request).expectedVersion)),
  );
  route('GET', '/materials/:id/processing-options', (request) => {
    const detail = app.getMaterialDetail(params(request).id);
    const revisionId = query(request).revision ?? detail.revision?.id;
    if (revisionId) {
      const revision = revisionMetadata(context.runtime, revisionId);
      if (!revision || revision.materialId !== detail.material.id)
        failure(404, '文本版本不存在或不属于此材料');
    }
    return readMaterialProcessingOptions(context.runtime, revisionId);
  });
}

const autosaveInput = z
  .object({
    expectedVersion: v.version,
    correctedText: z.string().max(2_000_000),
    segments: z.array(v.segment.extend({ id: v.key.optional() })).max(20_000),
  })
  .strict();
