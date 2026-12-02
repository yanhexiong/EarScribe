import {
  configuredSourceRegistry,
  readSourceProfiles,
  runtimeRecordDecoders,
  translationImportOptionsSchema,
} from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { body, failure, params } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import * as v from './validation.js';
import { z } from 'zod';
import { examSourceProfiles } from '@listening/sources';

export function registerSourceRoutes(route: RouteRegistrar, context: ServerContext): void {
  const { dir, jobs, store } = context.runtime;
  route('GET', '/sources', () => {
    const profiles = readSourceProfiles(dir).map((profile) => ({
      id: profile.id,
      title: profile.title,
      description: profile.description,
      subtitle: profile.title,
      color: 'mint',
      ruleRevision: profile.revision,
    }));
    return [
      ...profiles,
      ...examSourceProfiles.filter((exam) => !profiles.some((profile) => profile.id === exam.id)),
    ];
  });
  route('GET', '/sources/:sourceId/candidates', (request) =>
    store
      .list('candidates', runtimeRecordDecoders.candidates)
      .filter((candidate) => candidate.sourceId === params(request).sourceId),
  );
  route('POST', '/sources/:sourceId/refresh', (request) => {
    if (!configuredSourceRegistry(dir).has(params(request).sourceId))
      failure(404, '没有配置该来源的解析规则');
    return { jobId: jobs.enqueue('source_refresh', { sourceId: params(request).sourceId }).id };
  });
  route('POST', '/sources/:sourceId/import', (request) => {
    if (!configuredSourceRegistry(dir).has(params(request).sourceId))
      failure(404, '没有配置该来源的解析规则');
    const input = z
      .object({
        sourceItemId: v.key,
        collectionId: v.key.nullable().optional(),
        translation: translationImportOptionsSchema.optional(),
      })
      .strict()
      .parse(body(request));
    if (input.collectionId) context.runtime.library.getShelf(input.collectionId);
    return {
      jobId: jobs.enqueue('source_import', {
        sourceId: params(request).sourceId,
        ...input,
      }).id,
    };
  });
}
