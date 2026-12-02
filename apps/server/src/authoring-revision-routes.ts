import { DomainError, saveTranslation, translationSegments } from '@listening/domain';
import { checkTranscriptSpelling } from '@listening/materials';
import { z } from 'zod';
import {
  featureModelStatus,
  revisionMetadata,
  translationGenerateSchema,
  type Runtime,
} from '@listening/runtime';
import type { FastifyRequest } from 'fastify';
import type { RouteRegistrar as Route } from './route-adapter.js';
import { publicTask } from './task-routes.js';

const id = (request: FastifyRequest) => (request.params as { id: string }).id;

export function registerRevisionTranslationRoutes(route: Route, runtime: Runtime): void {
  route('GET', '/revisions/:id/spelling-check', (request) => {
    const revision = revisionMetadata(runtime, id(request));
    if (!revision) throw new DomainError('not_found', '文稿修订不存在', { entityId: id(request) });
    runtime.app.getMaterialDetail(revision.materialId);
    return {
      revisionId: revision.id,
      revisionVersion: revision.version,
      ...checkTranscriptSpelling(revision.correctedText),
    };
  });
  route('GET', '/revisions/:id/translations', (request) => {
    const revisionId = id(request);
    const state = runtime.store.read({ aggregate: 'revision', id: revisionId });
    translationSegments(state, revisionId);
    const config = featureModelStatus(runtime.dir, 'translation');
    return {
      revisionId,
      language: 'zh-CN',
      items: (state.translations ?? []).filter(
        (translation) => translation.revisionId === revisionId,
      ),
      model: { configured: config.configured, name: config.model || null },
    };
  });
  route('PUT', '/revisions/:id/translations/:segmentId', (request) => {
    const body = z
      .object({
        text: z.string().max(20000),
        expectedVersion: z.number().int().positive().nullable(),
      })
      .strict()
      .parse(request.body);
    const segmentId = (request.params as { segmentId: string }).segmentId;
    return runtime.store.run(
      (state) =>
        saveTranslation(
          state,
          id(request),
          segmentId,
          body.text,
          'user',
          body.expectedVersion,
          new Date().toISOString(),
        ),
      { aggregate: 'revision', id: id(request) },
    );
  });
  route('POST', '/revisions/:id/translations/generate', (request) => {
    const input = translationGenerateSchema.parse(request.body),
      revisionId = id(request),
      state = runtime.store.read({ aggregate: 'revision', id: revisionId }),
      segments = translationSegments(state, revisionId);
    if (
      input.segmentIds?.some((segmentId) => !segments.some((segment) => segment.id === segmentId))
    )
      throw new DomainError('validation_error', '翻译范围包含其他修订的句子');
    const config = featureModelStatus(runtime.dir, 'translation');
    if (!config.configured)
      throw new DomainError(
        'validation_error',
        config.reason ?? '句子翻译未配置，请在设置中分配模型',
      );
    const revision = state.materialRevisions.find((entry) => entry.id === revisionId)!;
    return publicTask(
      runtime.jobs.enqueue('translate_segments', {
        ...input,
        revisionId,
        materialId: revision.materialId,
      }),
    );
  });
}
