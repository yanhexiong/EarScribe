import type { ErrorGroupQuery, ErrorQuery } from '@listening/contracts';
import {
  aggregateStudyCalendarDay,
  aggregateStudyCalendarMonth,
  studyCalendarDateFormatter,
  studyCalendarRange,
} from '@listening/domain';
import { readStudyCalendar } from '@listening/storage';
import { materialMediaIds } from '@listening/runtime';
import { z } from 'zod';
import { requireDerivedReadiness } from './derived-readiness.js';
import type { RouteRegistrar } from './route-adapter.js';
import { body, failure, params, query } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import * as v from './validation.js';

export function registerLearningHistoryRoutes(route: RouteRegistrar, context: ServerContext): void {
  const { runtime } = context;
  const { app, store } = runtime;

  for (const kind of ['month', 'day'] as const) {
    route('GET', '/study-calendar/' + kind, (request) => {
      const input = query(request);
      const period = kind === 'month' ? input.month : input.date;
      const length = kind === 'month' ? 7 : 10;
      const range =
        typeof period === 'string' && period.length === length ? studyCalendarRange(period) : null;
      if (!period || !range) return failure(400, '学习日历日期格式无效');
      const timeZone = input.timeZone ?? 'UTC';
      if (typeof timeZone !== 'string' || timeZone.length > 100) {
        return failure(400, '学习日历时区无效');
      }
      let localDate: ReturnType<typeof studyCalendarDateFormatter>;
      try {
        localDate = studyCalendarDateFormatter(timeZone);
      } catch {
        return failure(400, '学习日历时区无效');
      }
      const source = store.readTransaction(() => {
        store.derivedRegistry.requireReady(store.db, ['history']);
        return readStudyCalendar(store.db, 'local', range);
      });
      return kind === 'month'
        ? aggregateStudyCalendarMonth(source, period, localDate)
        : aggregateStudyCalendarDay(source, period, localDate);
    });
  }

  const enrichErrors = (errors: ReturnType<typeof app.getErrors>) => {
    const media = materialMediaIds(
      runtime,
      errors.map((error) => error.observation.context.materialId),
    );
    return errors.map((e) => ({
      ...e,
      mediaId: media.get(e.observation.context.materialId),
    }));
  };
  route('GET', '/errors', (r) => {
    requireDerivedReadiness(runtime, ['history']);
    return enrichErrors(app.getErrors({ ...query(r), learnerId: 'local' } as ErrorQuery));
  });
  route('PATCH', '/errors/:id/analysis', (r) =>
    app.confirmErrorAnalysis({ ...v.analysis.parse(body(r)), observationId: params(r).id }),
  );
  route('DELETE', '/errors/:id', (r) =>
    app.deleteErrorObservation({ observationId: params(r).id }),
  );
  route('GET', '/error-groups', (r) => {
    requireDerivedReadiness(runtime, ['history']);
    return app.getErrorGroups({ ...query(r), learnerId: 'local' } as ErrorGroupQuery);
  });
  route('GET', '/error-groups/:id', (r) => {
    requireDerivedReadiness(runtime, ['history']);
    const group = app.getErrorGroups({ learnerId: 'local' }).find((g) => g.id === params(r).id);
    if (!group) failure(404, '归纳分组不存在');
    return {
      ...group,
      observations: enrichErrors(
        app
          .getErrors({ learnerId: 'local' })
          .filter((e) => group!.observationIds.includes(e.observation.id)),
      ),
    };
  });
  route(
    'GET',
    '/learning-items',
    () => store.read({ aggregate: 'learningItems', learnerId: 'local' }).learningItems,
  );
  route('POST', '/learning-items', (r) =>
    app.createLearningItem(
      z
        .object({ exerciseVersionId: v.key, blankId: v.key, favorite: z.boolean().optional() })
        .strict()
        .parse(body(r)),
    ),
  );
  route('PATCH', '/learning-items/:id', (r) =>
    store.transaction(() => {
      const input = body(r);
      let result = store
        .read({ aggregate: 'learningItem', id: params(r).id, learnerId: 'local' })
        .learningItems.find((i) => i.id === params(r).id);
      if (!result) failure(404, '学习项不存在');
      let expectedVersion = Number(input.expectedVersion ?? result!.version);
      if (typeof input.favorite === 'boolean') {
        result = app.setLearningItemFavorite({
          learningItemId: params(r).id,
          favorite: input.favorite,
          expectedVersion,
        });
        expectedVersion = result.version;
      }
      if (typeof input.paused === 'boolean')
        result = app.setLearningItemPaused({
          learningItemId: params(r).id,
          paused: input.paused,
          expectedVersion,
        });
      return result;
    }),
  );
}
