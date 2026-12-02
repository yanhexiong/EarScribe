import { dueReviewsWithCues } from '@listening/runtime';
import { z } from 'zod';
import { requireDerivedReadiness } from './derived-readiness.js';
import type { RouteRegistrar } from './route-adapter.js';
import { body, failure, params, query } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import * as v from './validation.js';

export function registerReviewRoutes(route: RouteRegistrar, context: ServerContext): void {
  const { runtime } = context;
  const { app, jobs, store } = runtime;

  route('GET', '/reviews/due', (r) => {
    const limit = z.coerce.number().int().min(1).max(100).default(20).parse(query(r).limit);
    const cards = query(r).cards
      ? z.array(v.key).max(100).parse(query(r).cards!.split(','))
      : undefined;
    return dueReviewsWithCues(runtime, limit, cards);
  });
  route('POST', '/reviews/:id/attempts', (r) =>
    app.submitReviewAnswer({ ...v.reviewAnswer.parse(body(r)), cardId: params(r).id }),
  );
  route('POST', '/reviews/:id/grade', (r) => {
    const input = v.reviewGrade.parse(body(r));
    const reviewAttempt = store
      .read({ aggregate: 'reviewAttempt', learnerId: 'local', id: input.reviewAttemptId })
      .reviewAttempts.find((a) => a.id === input.reviewAttemptId);
    if (reviewAttempt?.cardId !== params(r).id) failure(400, '复习卡片不匹配');
    const result = app.gradeReview(input);
    return { ...result, dueAt: result.scheduledCard.dueAt };
  });
  route('GET', '/stats', (r) => {
    requireDerivedReadiness(runtime, ['statistics']);
    return app.getStats({ learnerId: 'local', from: query(r).from, to: query(r).to });
  });
  route('POST', '/sessions/:id/error-summary', (r) => {
    app.getSessionDetail(params(r).id);
    const job = jobs.enqueue('error_summary', {
      sessionId: params(r).id,
      stateVersion: store.readStateVersion(),
    });
    return { jobId: job.id };
  });
}
