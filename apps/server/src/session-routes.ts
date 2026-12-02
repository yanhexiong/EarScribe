import { sessionCatalog } from '@listening/runtime';
import { z } from 'zod';
import type { RouteRegistrar } from './route-adapter.js';
import { body, params, query } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import * as v from './validation.js';

export function registerSessionRoutes(route: RouteRegistrar, context: ServerContext): void {
  const { runtime } = context;
  const { app, store } = runtime;

  route('GET', '/sessions', (r) => {
    const input = z
      .object({
        limit: z.coerce.number().int().min(1).max(500).optional(),
        cursor: z.string().optional(),
      })
      .parse(query(r));
    return sessionCatalog(runtime, input);
  });
  route('POST', '/sessions', (r) => {
    const input = body(r);
    return context.enrichSession(
      app.startSession(
        context.exerciseVersionId(v.key.parse(input.exerciseVersionId ?? input.exerciseId)),
      ),
    );
  });
  route('GET', '/sessions/:id', (r) => context.enrichSession(app.getSessionDetail(params(r).id)));
  route('PATCH', '/sessions/:id/draft', (r) =>
    app.saveSessionDraft({ ...v.draft.parse(body(r)), sessionId: params(r).id }),
  );
  route('POST', '/sessions/:id/events', (r) => {
    app.getSessionDetail(params(r).id);
    const events = z
      .array(
        z.object({
          id: v.key,
          type: z.enum(['replay', 'rate_change', 'skip', 'answer_review']),
          at: z.string(),
          segmentId: z.string().optional(),
        }),
      )
      .parse(body(r).events ?? []);
    for (const e of events)
      if (!store.get('events', e.id)) store.put('events', e.id, { ...e, sessionId: params(r).id });
    return { saved: events.length };
  });
  route('POST', '/sessions/:id/attempts', (r) =>
    app.submitAttempt({ ...v.attempt.parse(body(r)), sessionId: params(r).id }),
  );
  route('POST', '/sessions/:id/submit', (r) =>
    context.enrichSession(
      app.submitUnit({
        ...z
          .object({
            expectedVersion: v.version,
            submissionId: v.key,
            answersByBlank: v.answers,
            skippedBlankIds: z.array(v.key).optional(),
          })
          .parse(body(r)),
        sessionId: params(r).id,
      }),
    ),
  );
  route('POST', '/attempts/:id/corrections', (r) => {
    const input = z
      .object({
        submissionId: v.key,
        answersByBlank: v.answers,
        analysisUpdates: z
          .array(v.analysis.extend({ observationId: v.key }))
          .max(500)
          .optional(),
      })
      .parse(body(r));
    return app.correctAttempt({ ...input, attemptId: params(r).id });
  });
  route('POST', '/attempts/:id/invalidate', (r) =>
    app.invalidateAttempt({
      attemptId: params(r).id,
      reason: z.string().min(1).parse(body(r).reason),
    }),
  );
}
