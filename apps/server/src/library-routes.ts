import type { RouteRegistrar as RegisterRoute } from './route-adapter.js';
import type { FastifyRequest } from 'fastify';
import type { Runtime } from '@listening/runtime';
import { DomainError } from '@listening/domain';
import { z } from 'zod';
import { key, version } from './validation.js';
import {
  COLLECTION_CATEGORIES,
  COLLECTION_COVER_STYLES,
  DAILY_DICTATION_MAX,
  DAILY_REVIEW_MAX,
  WORKLOAD_PRESETS,
  type CreateShelfInput,
} from '@listening/contracts';
import { runtimeRecordDecoders } from '@listening/runtime';
import { withCollectionCover } from './collection-cover.js';

const shelfInput = z.object({
  title: z.string().trim().min(1).max(300),
  kind: z.enum(['book', 'program', 'collection']).optional(),
  category: z.enum(COLLECTION_CATEGORIES).optional(),
  cover: z
    .discriminatedUnion('mode', [
      z.object({ mode: z.literal('generated'), style: z.enum(COLLECTION_COVER_STYLES) }),
      z.object({ mode: z.literal('custom'), mediaId: key }),
    ])
    .optional(),
  description: z.string().max(4000).optional(),
});
const routeIds = (request: FastifyRequest) => request.params as Record<string, string>;

export function registerLibraryRoutes(route: RegisterRoute, runtime: Runtime) {
  const { library, store, app } = runtime;
  route('GET', '/library/materials', () => library.listMaterialOptions());
  const withCover = <T extends CreateShelfInput>(input: T, coverId?: string): T => {
    if (coverId) return { ...input, cover: { mode: 'custom', mediaId: coverId } };
    if (input.cover?.mode === 'custom') {
      const image = store.get('media', input.cover.mediaId, runtimeRecordDecoders.media);
      if (
        !image ||
        !image.id.startsWith('cover_') ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)
      )
        throw new DomainError('validation_error', 'Collection cover image does not exist.');
    }
    return input;
  };
  for (const collectionPath of ['/collections', '/bookshelves']) {
    route('GET', collectionPath, () => library.listShelves());
    route('POST', collectionPath, (r) =>
      withCollectionCover(r, runtime, (body, coverId) =>
        library.createShelf(withCover(shelfInput.parse(body), coverId)),
      ),
    );
    route('GET', collectionPath + '/:id', (r) => library.getShelf(routeIds(r).id));
    route('PATCH', collectionPath + '/:id', (r) =>
      withCollectionCover(r, runtime, (body, coverId) =>
        library.updateShelf(
          routeIds(r).id,
          withCover(shelfInput.extend({ expectedVersion: version }).parse(body), coverId),
        ),
      ),
    );
    route('DELETE', collectionPath + '/:id', (r) => {
      library.removeShelf(
        routeIds(r).id,
        z.object({ expectedVersion: version }).parse(r.body).expectedVersion,
      );
      return { removed: true };
    });
    route('POST', collectionPath + '/:id/entries', (r) =>
      library.addEntry(
        routeIds(r).id,
        z
          .object({
            expectedVersion: version,
            parentId: key.nullable().optional(),
            title: z.string().trim().min(1).max(300),
            kind: z.enum(['section', 'unit']),
            materialRevisionId: key.optional(),
            exerciseVersionId: key.optional(),
          })
          .parse(r.body),
      ),
    );
    route('PATCH', collectionPath + '/:id/entries/:entryId', (r) =>
      library.updateEntry(
        routeIds(r).id,
        routeIds(r).entryId,
        z
          .object({
            expectedVersion: version,
            title: z.string().trim().min(1).max(300).optional(),
            parentId: key.nullable().optional(),
            position: z.number().int().nonnegative().optional(),
            exerciseVersionId: key.nullable().optional(),
          })
          .parse(r.body),
      ),
    );
    route('DELETE', collectionPath + '/:id/entries/:entryId', (r) =>
      library.removeEntry(
        routeIds(r).id,
        routeIds(r).entryId,
        z.object({ expectedVersion: version }).parse(r.body).expectedVersion,
      ),
    );
    route('POST', collectionPath + '/:id/entries/:entryId/start', (r) =>
      store.transaction(() => {
        const input = z.object({ expectedExerciseVersionId: key.optional() }).parse(r.body ?? {});
        const target = library.getStudyTarget(routeIds(r).id, routeIds(r).entryId);
        if (
          input.expectedExerciseVersionId &&
          input.expectedExerciseVersionId !== target.exerciseVersionId
        )
          throw new DomainError('conflict', '这个学习单元已更换练习，请刷新计划后重新安排');
        return target.activeSessionId
          ? app.getSessionDetail(target.activeSessionId)
          : app.startSession(target.exerciseVersionId);
      }),
    );
  }
  route('GET', '/daily-plan/settings', () => library.getPlanSettings());
  route('PATCH', '/daily-plan/settings', (r) =>
    library.updatePlanSettings(
      z
        .object({
          expectedVersion: z.number().int().nonnegative(),
          dailyMinutes: z.number().int().min(5).max(180).optional(),
          shelfIds: z.array(key).max(100).optional(),
          includeReviews: z.boolean().optional(),
          prioritizeOverdueErrors: z.boolean().optional(),
          workloadPreset: z.enum(WORKLOAD_PRESETS).optional(),
          dailyReviewCount: z.number().int().min(0).max(DAILY_REVIEW_MAX).optional(),
          dailyDictationCount: z.number().int().min(0).max(DAILY_DICTATION_MAX).optional(),
        })
        .parse(r.body),
    ),
  );
  route('GET', '/daily-plan/today', () => library.getTodayPlan());
  route('POST', '/daily-plan/today/tasks/:taskId/start', (r) =>
    store.transaction(() => {
      const id = key.parse(routeIds(r).taskId);
      const task = library.getTodayPlan().tasks.find((candidate) => candidate.id === id);
      if (
        !task ||
        task.kind !== 'study' ||
        !task.exerciseVersionId ||
        task.status === 'unavailable'
      )
        throw new DomainError('conflict', 'This dictation is no longer available in today’s plan.');
      if (task.sessionId) return app.getSessionDetail(task.sessionId);
      return app.startSession(task.exerciseVersionId);
    }),
  );
  route('POST', '/daily-plan/today', (r) =>
    library.generateTodayPlan(
      z
        .object({
          regenerate: z.boolean().optional(),
          expectedVersion: version.optional(),
        })
        .parse(r.body ?? {}),
    ),
  );
}
