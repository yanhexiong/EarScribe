import { clozeStageIssues } from '@listening/contracts';
import { revisionMetadata } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { body, failure, params } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import * as v from './validation.js';

export function registerExerciseRoutes(route: RouteRegistrar, context: ServerContext): void {
  const { runtime } = context;
  const { app, store } = runtime;

  route('POST', '/exercises', (r) => {
    const input = v.exercise.parse(body(r));
    const material = app.getMaterialDetail(input.materialId).material;
    const revision = revisionMetadata(runtime, input.materialRevisionId);
    if (revision?.materialId === material.id) {
      const revisionSegments = store
        .read({ aggregate: 'revision', id: revision.id })
        .segments.filter((segment) => segment.revisionId === revision.id)
        .sort((left, right) => left.ordinal - right.ordinal);
      const readinessIssues = clozeStageIssues(material, revision ?? null, revisionSegments);
      if (readinessIssues.length)
        failure(400, [...new Set(readinessIssues.map((issue) => issue.message))].join(' '));
    }
    const result = app.createExerciseDraft(input);
    return {
      ...result,
      exerciseId: result.exercise.id,
      exerciseVersionId: result.exerciseVersion.id,
    };
  });
  route('GET', '/exercises/:id', (r) => {
    const id = context.exerciseVersionId(params(r).id);
    const state = store.read({ aggregate: 'exercise', id, includeRevisionBody: true });
    const version = state.exerciseVersions.find((e) => e.id === id);
    if (!version) failure(404, '练习不存在');
    return {
      exerciseVersion: version,
      blanks: state.blanks.filter((b) => b.exerciseVersionId === version!.id),
      segments: state.segments.filter((s) => version!.segmentIds.includes(s.id)),
    };
  });
  route('PATCH', '/exercises/:id', (r) => {
    const input = v.exercisePatch.parse(body(r));
    const state = store.read({ aggregate: 'revision', id: input.materialRevisionId });
    const revision = state.materialRevisions.find((entry) => entry.id === input.materialRevisionId);
    if (revision) {
      const material = app.getMaterialDetail(revision.materialId).material;
      const issues = clozeStageIssues(
        material,
        revision,
        state.segments
          .filter((entry) => entry.revisionId === revision.id)
          .sort((a, b) => a.ordinal - b.ordinal),
      );
      if (issues.length) failure(400, issues[0]!.message);
    }
    return app.updateExerciseDraft(
      context.exerciseVersionId(params(r).id),
      input.expectedVersion,
      input,
    );
  });
  route('POST', '/exercises/:id/rebase', (r) => {
    const input = v.exercisePatch.parse(body(r));
    const id = context.exerciseVersionId(params(r).id);
    const state = store.read({
      aggregate: 'exercise',
      id,
      includeRevisionBody: true,
      targetRevisionIds: [input.materialRevisionId],
    });
    const remaining = state.blanks
      .filter((blank) => blank.exerciseVersionId === id)
      .map((blank) => ({
        answer: blank.answer,
        variants: JSON.stringify([...blank.acceptedAnswers].sort()),
      }));
    for (const blank of input.blanks) {
      const segment = state.segments.find(
        (entry) => entry.id === blank.segmentId && entry.revisionId === input.materialRevisionId,
      );
      const answer = segment?.text.slice(blank.startOffset, blank.endOffset);
      const variants = JSON.stringify([...(blank.acceptedAnswers ?? [])].sort());
      const index = remaining.findIndex(
        (entry) => entry.answer === answer && entry.variants === variants,
      );
      if (index < 0) failure(400, '校对阶段只能迁移原有挖空；新增或修改挖空须先完成文稿校对。');
      remaining.splice(index, 1);
    }
    return app.updateExerciseDraft(id, input.expectedVersion, input);
  });
  route('POST', '/exercises/:id/fork', (r) =>
    app.forkExerciseDraft(context.exerciseVersionId(params(r).id)),
  );
  route('POST', '/exercises/:id/publish', (r) => {
    const id = context.exerciseVersionId(params(r).id);
    const state = store.read({ aggregate: 'exercise', id, includeRevisionBody: true });
    const version = state.exerciseVersions.find((entry) => entry.id === id);
    const revision = state.materialRevisions.find(
      (entry) => entry.id === version?.materialRevisionId,
    );
    if (revision) {
      const material = app.getMaterialDetail(revision.materialId).material;
      const issues = clozeStageIssues(
        material,
        revision,
        state.segments
          .filter((entry) => entry.revisionId === revision.id)
          .sort((a, b) => a.ordinal - b.ordinal),
      );
      if (issues.length) failure(400, issues[0]!.message);
    }
    return app.publishExerciseVersion(id, v.version.parse(body(r).expectedVersion));
  });
  route('POST', '/exercises/:id/discard', (r) =>
    app.discardExerciseDraft(
      context.exerciseVersionId(params(r).id),
      v.version.parse(body(r).expectedVersion),
    ),
  );
}
