import { type RouteRegistrar } from './route-adapter.js';
import { body, failure, params, query } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import { type Runtime } from '@listening/runtime';
import { z } from 'zod';

const optionalField = z.string().trim().max(140).nullable().optional();
const metadataPatch = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    series: optionalField,
    chapter: optionalField,
    narrator: optionalField,
    difficulty: optionalField,
  })
  .strict();

export function getMaterialRevisionDetail(
  runtime: Runtime,
  materialId: string,
  requestedRevision?: string,
) {
  const detail = runtime.app.getMaterialDetail(materialId);
  if (!requestedRevision || detail.revision?.id === requestedRevision) return detail;
  const state = runtime.store.read({ aggregate: 'revision', id: requestedRevision });
  const revision = state.materialRevisions.find(
    (item) => item.id === requestedRevision && item.materialId === materialId,
  );
  if (!revision) return failure(404, '指定的文字版本不属于此材料');
  return {
    ...detail,
    revision,
    segments: state.segments
      .filter((segment) => segment.revisionId === revision.id)
      .sort((a, b) => a.ordinal - b.ordinal),
  };
}

export function registerMaterialContentRoutes(route: RouteRegistrar, context: ServerContext): void {
  const { app, store } = context.runtime;
  route('GET', '/materials/:id', (request) => {
    const detail = getMaterialRevisionDetail(
      context.runtime,
      params(request).id,
      query(request).revisionId,
    );
    return { ...detail, document: store.get('documents', detail.revision?.id ?? '') };
  });
  route('PATCH', '/materials/:id', (request) =>
    app.updateMaterialMetadata(params(request).id, metadataPatch.parse(body(request))),
  );
}
