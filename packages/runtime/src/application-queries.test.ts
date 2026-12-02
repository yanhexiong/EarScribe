import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime, type Runtime } from './runtime.js';
import {
  importedMaterial,
  materialMediaIds,
  revisionMetadata,
  resolveExerciseVersionId,
  sessionCatalog,
} from './application-queries.js';
import { dueReviewsWithCues } from './review-cues.js';

const fixtures: Runtime[] = [];
afterEach(async () => {
  for (const runtime of fixtures.splice(0)) {
    runtime.store.close();
    await rm(runtime.dir, { recursive: true, force: true });
  }
});
async function fixture() {
  const runtime = await createRuntime(await mkdtemp(join(tmpdir(), 'listening-query-')));
  fixtures.push(runtime);
  return runtime;
}
function exercise(runtime: Runtime, title: string) {
  const text = 'A small dog sleeps.';
  const detail = runtime.app.createMaterial({
    title,
    source: 'other',
    sourceItemId: title,
    mediaId: 'media-' + title,
    durationMs: 5000,
    initialText: text,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: 0,
        timeEndMs: 4000,
        alignmentStatus: 'manual',
      },
    ],
  });
  const revision = runtime.app.publishRevision(
    detail.revision!.id,
    detail.revision!.version,
  ).revision!;
  const draft = runtime.app.createExerciseDraft({
    materialId: detail.material.id,
    materialRevisionId: revision.id,
    segmentIds: [detail.segments[0]!.id],
    blanks: [
      {
        segmentId: detail.segments[0]!.id,
        startOffset: 8,
        endOffset: 11,
        targetLemma: 'dog',
        partOfSpeechHint: 'noun',
        metadataSource: 'user',
      },
    ],
  });
  const version = runtime.app.publishExerciseVersion(
    draft.exerciseVersion.id,
    draft.exerciseVersion.version,
  );
  return { detail, revision, version, blank: draft.blanks[0]! };
}

describe('indexed application read models', () => {
  it('looks up one revision and source identity without decoding unrelated materials', async () => {
    const runtime = await fixture();
    const first = exercise(runtime, 'first');
    const second = exercise(runtime, 'second');
    runtime.store.db
      .prepare("UPDATE state_rows SET json='broken' WHERE entity='segments' AND revision_id=?")
      .run(second.revision.id);
    expect(revisionMetadata(runtime, first.revision.id)?.id).toBe(first.revision.id);
    expect(importedMaterial(runtime, 'other', 'first')?.id).toBe(first.detail.material.id);
    expect(resolveExerciseVersionId(runtime, first.version.exerciseId)).toBe(first.version.id);
    expect(
      runtime.store
        .read({ aggregate: 'exercise', id: first.version.id, includeRevisionBody: true })
        .segments.map((segment) => segment.id),
    ).toEqual(first.version.segmentIds);
    expect(
      materialMediaIds(runtime, [first.detail.material.id, second.detail.material.id]),
    ).toEqual(
      new Map([
        [first.detail.material.id, 'media-first'],
        [second.detail.material.id, 'media-second'],
      ]),
    );
  });

  it('counts sessions in SQL without hydrating attempt payloads, preserving order and optional pagination', async () => {
    const runtime = await fixture();
    const item = exercise(runtime, 'sessions');
    const first = runtime.app.startSession(item.version.id);
    runtime.app.submitAttempt({
      sessionId: first.session.id,
      segmentId: item.detail.segments[0]!.id,
      submissionId: 'first-submit',
      answersByBlank: { [item.blank.id]: 'dog' },
    });
    const second = runtime.app.startSession(item.version.id);
    runtime.store.db
      .prepare(`UPDATE state_rows SET json='{"id":"broken"}' WHERE entity='attempts'`)
      .run();
    const rows = sessionCatalog(runtime);
    expect(rows.map((row) => row.session.id)).toEqual([second.session.id, first.session.id]);
    expect(rows.map((row) => row.completedSegments)).toEqual([0, 1]);
    expect(sessionCatalog(runtime, { limit: 1 })).toEqual([rows[0]]);
    expect(sessionCatalog(runtime, { limit: 1, cursor: second.session.id })).toEqual([rows[1]]);
  });

  it('builds due cues from a selected batch and ignores corrupt unrelated segment payloads', async () => {
    const runtime = await fixture();
    const item = exercise(runtime, 'review');
    const other = exercise(runtime, 'unrelated');
    const session = runtime.app.startSession(item.version.id);
    runtime.app.submitAttempt({
      sessionId: session.session.id,
      segmentId: item.detail.segments[0]!.id,
      submissionId: 'review-submit',
      answersByBlank: { [item.blank.id]: 'cat' },
    });
    runtime.store.db
      .prepare("UPDATE state_rows SET json='broken' WHERE entity='segments' AND revision_id=?")
      .run(other.revision.id);
    const due = dueReviewsWithCues(runtime, 20);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      materialId: item.detail.material.id,
      mediaId: 'media-review',
      targetBlank: { id: item.blank.id },
      segment: { id: item.detail.segments[0]!.id },
    });
    expect(due[0]!.cues.length).toBeGreaterThan(0);
  });
});
