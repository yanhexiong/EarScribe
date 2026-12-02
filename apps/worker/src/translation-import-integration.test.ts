import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { JobRunner } from './runner.js';

it('runs a translation-only import through HTTP, the real job registry and persisted checkpoints', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'translation-import-integration-'));
  const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    const created = runtime.app.createMaterial({
      title: 'ASR transcript',
      durationMs: 4000,
      transcriptKind: 'transcription',
      initialText: 'Yeah.\nIt works.',
      initialSegments: [
        { text: 'Yeah.', textStartOffset: 0, textEndOffset: 5, timeStartMs: 0, timeEndMs: 2000 },
        {
          text: 'It works.',
          textStartOffset: 6,
          textEndOffset: 15,
          timeStartMs: 2000,
          timeEndMs: 4000,
        },
      ],
    });
    const revisionId = created.revision!.id;
    const before = runtime.app.getMaterialDetail(created.material.id);
    const response = await server.inject({
      method: 'POST',
      url: `/api/v1/revisions/${revisionId}/translations/import`,
      payload: {
        source: {
          kind: 'subtitle_file',
          fileName: 'bilingual.srt',
          text: '1\n00:00:01,500 --> 00:00:02,500\nYeah.\n对。\n\n2\n00:00:02,500 --> 00:00:03,500\nIt works.\n确实有用。\n\n3\n00:00:05,000 --> 00:00:06,000\n未匹配。\n',
        },
      },
    });
    expect(response.statusCode).toBe(202);
    const jobId = response.json().data.jobId;
    await new JobRunner(runtime).runOnce();
    const task = runtime.jobs.get(jobId)!;
    expect(task.status, task.error ?? JSON.stringify(task.output)).toBe('succeeded');
    expect(task.output).toMatchObject({
      revisionId,
      filledCount: 2,
      replacedCount: 0,
      noCueCount: 0,
      unmatchedCues: [{ text: '未匹配。', timeStartMs: 5000, timeEndMs: 6000 }],
    });
    const after = runtime.app.getMaterialDetail(created.material.id);
    expect(after.revision?.version).toBe(before.revision?.version);
    expect(after.segments.map((s) => [s.id, s.text, s.timeStartMs, s.timeEndMs])).toEqual(
      before.segments.map((s) => [s.id, s.text, s.timeStartMs, s.timeEndMs]),
    );
    const translations = runtime.store.read({
      aggregate: 'revision',
      id: revisionId,
    }).translations!;
    expect(translations.map((t) => t.text)).toEqual(['对。', '确实有用。']);
    expect(
      translations.every((t) => t.source === 'subtitle' && t.origin?.kind === 'subtitle_file'),
    ).toBe(true);
    expect(after.segments.every((s) => s.translationNeedsReview)).toBe(true);
    expect(task.checkpoints.translationImportOutput).toEqual(task.output);
    expect(task.progress?.steps.every((s) => s.status !== 'running')).toBe(true);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
