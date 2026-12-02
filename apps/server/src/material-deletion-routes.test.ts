import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-material-delete-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
});

afterEach(async () => {
  await built?.server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('material soft deletion', () => {
  it('previews impact, cancels active jobs and keeps learning history and shared media', async () => {
    const { runtime, server } = built;
    const text = 'Two birds fly.';
    const media = {
      id: 'shared-media',
      filename: 'shared.mp3',
      originalName: 'shared.mp3',
      mimeType: 'audio/mpeg',
      durationMs: 3000,
      size: 12,
      sha256: 'a'.repeat(64),
      createdAt: new Date().toISOString(),
    };
    runtime.store.put('media', media.id, media);
    const material = runtime.app.createMaterial({
      title: 'Birds',
      mediaId: media.id,
      durationMs: media.durationMs,
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 0,
          timeEndMs: media.durationMs,
          alignmentStatus: 'manual',
        },
      ],
    });
    const blankStart = text.indexOf('birds');
    const draft = runtime.app.createExerciseDraft({
      materialId: material.material.id,
      materialRevisionId: material.revision!.id,
      title: 'Birds',
      segmentIds: material.segments.map((segment) => segment.id),
      blanks: [
        {
          segmentId: material.segments[0]!.id,
          startOffset: blankStart,
          endOffset: blankStart + 'birds'.length,
        },
      ],
    });
    const exerciseVersion = runtime.app.publishExerciseVersion(
      draft.exerciseVersion.id,
      draft.exerciseVersion.version,
    );
    const completed = runtime.app.startSession(exerciseVersion.id);
    runtime.app.submitAttempt({
      sessionId: completed.session.id,
      segmentId: material.segments[0]!.id,
      submissionId: 'delete-route-wrong-answer',
      answersByBlank: { [draft.blanks[0]!.id]: 'bird' },
    });
    const nextDraft = runtime.app.forkExerciseDraft(exerciseVersion.id);
    const plannedVersion = runtime.app.publishExerciseVersion(
      nextDraft.exerciseVersion.id,
      nextDraft.exerciseVersion.version,
    );
    const active = runtime.app.startSession(plannedVersion.id);

    const otherMaterial = runtime.app.createMaterial({
      title: 'Shared audio listener',
      mediaId: media.id,
      durationMs: media.durationMs,
    });
    const shelf = runtime.library.createShelf({ title: 'Bird practice', kind: 'book' }).shelf;
    const shelfDetail = runtime.library.addEntry(shelf.id, {
      expectedVersion: shelf.version,
      title: 'Birds',
      kind: 'unit',
      materialRevisionId: material.revision!.id,
      exerciseVersionId: plannedVersion.id,
    });
    runtime.library.generateTodayPlan();

    const cacheIdentity = `${'a'.repeat(64)}-${'b'.repeat(64)}-${'c'.repeat(64)}`;
    const cacheRoot = join(dir, 'ctc-emissions');
    await mkdir(join(cacheRoot, 'owners', cacheIdentity), { recursive: true });
    await writeFile(join(cacheRoot, cacheIdentity + '.npz'), 'disposable emissions');
    await writeFile(join(cacheRoot, cacheIdentity + '.json'), '{}');
    await writeFile(
      join(cacheRoot, 'owners', cacheIdentity, 'owner.json'),
      JSON.stringify({ identity: cacheIdentity, mediaId: media.id }),
    );
    const queued = runtime.jobs.enqueue('generate', { materialId: material.material.id });
    const waiting = runtime.jobs.enqueue('align', { materialId: material.material.id });
    const running = runtime.jobs.claim()!;
    expect(running.status).toBe('running');

    const before = runtime.store.readFullSnapshot();
    const preview = await server.inject(
      `/api/v1/materials/${material.material.id}/deletion-impact`,
    );
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data).toMatchObject({
      materialId: material.material.id,
      title: 'Birds',
      alreadyDeleted: false,
      exerciseCount: 1,
      exerciseVersionCount: 2,
      activeSessionCount: 1,
      completedSessionCount: 1,
      submittedAttemptCount: 1,
      wrongBlankCount: 1,
      errorObservationCount: 1,
      bookshelfUnitCount: 1,
      pendingPlanTaskCount: 1,
      mediaId: media.id,
      mediaShared: true,
      activeTaskCount: 2,
      queuedTaskCount: 1,
      runningTaskCount: 1,
    });

    const deleted = await server.inject({
      method: 'DELETE',
      url: `/api/v1/materials/${material.material.id}`,
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().data).toMatchObject({
      materialId: material.material.id,
      alreadyDeleted: false,
      cancelledTaskIds: expect.arrayContaining([queued.id, waiting.id]),
      mediaRemoved: false,
    });
    expect(runtime.jobs.get(queued.id)?.status).toBe('cancelled');
    expect(runtime.jobs.get(waiting.id)?.status).toBe('cancelled');
    expect(runtime.jobs.claim()).toBeUndefined();
    expect(runtime.store.get('media', media.id)).toEqual(media);
    expect(
      runtime.store
        .readFullSnapshot()
        .materials.find((item) => item.id === otherMaterial.material.id),
    ).toMatchObject({ archivedAt: null, mediaId: media.id });

    expect((await server.inject('/api/v1/materials')).json().data).not.toContainEqual(
      expect.objectContaining({ id: material.material.id }),
    );
    expect((await server.inject(`/api/v1/materials/${material.material.id}`)).statusCode).toBe(404);
    expect(
      runtime.library
        .getShelf(shelf.id)
        .entries.find((entry) => entry.id === shelfDetail.entries[0]!.id),
    ).toMatchObject({ availability: 'unavailable' });
    expect(
      runtime.library
        .getTodayPlan()
        ?.tasks.find((task) => task.exerciseVersionId === plannedVersion.id),
    ).toMatchObject({ status: 'unavailable' });
    expect(() => runtime.app.startSession(plannedVersion.id)).toThrowError();

    const restarted = await server.inject({
      method: 'POST',
      url: `/api/v1/jobs/${queued.id}/retry`,
    });
    expect(restarted.statusCode).toBe(404);
    expect(runtime.jobs.get(queued.id)?.status).toBe('cancelled');

    const after = runtime.store.readFullSnapshot();
    expect(after.attempts).toEqual(before.attempts);
    expect(after.errorObservations).toEqual(before.errorObservations);
    expect(after.sessions.find((session) => session.id === completed.session.id)?.status).toBe(
      'completed',
    );
    expect(after.sessions.find((session) => session.id === active.session.id)?.status).toBe(
      'abandoned',
    );

    await expect(access(join(cacheRoot, cacheIdentity + '.npz'))).rejects.toThrow();
    await expect(access(join(cacheRoot, cacheIdentity + '.json'))).rejects.toThrow();
    const repeated = await server.inject({
      method: 'DELETE',
      url: `/api/v1/materials/${material.material.id}`,
    });
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json().data).toMatchObject({
      alreadyDeleted: true,
      archivedAt: deleted.json().data.archivedAt,
      cancelledTaskIds: [],
    });
  });
});
