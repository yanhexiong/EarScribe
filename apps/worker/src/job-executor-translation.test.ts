import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Runtime } from '@listening/runtime';
import { createRuntimeForTest } from '../../../tests/helpers/derived-data.js';
import { defaultAdapters } from './worker-adapters.js';
import { executeClaimedJob } from './job-executor.js';
import { summarizeAcquiredTranslationOutput } from './acquired-translation.js';

const { getJobHandler, runTranslationImport } = vi.hoisted(() => ({
  getJobHandler: vi.fn(),
  runTranslationImport: vi.fn(),
}));

vi.mock('./job-handlers.js', () => ({ getJobHandler }));
vi.mock('./translation-import.js', () => ({ runTranslationImport }));

let runtime: Runtime;
let dir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'acquired-translation-'));
  runtime = await createRuntimeForTest(dir);
});

afterEach(async () => {
  runtime?.store.close();
  await rm(dir, { recursive: true, force: true });
});

type SourceTaskType =
  'align' | 'local_transcribe' | 'subtitle_ocr' | 'source_import' | 'url_import';

function setupSourceTask(type: SourceTaskType = 'local_transcribe') {
  const material = runtime.app.createMaterial({
    title: 'Acquisition',
    initialText: 'We are ready.',
    initialSegments: [
      {
        text: 'We are ready.',
        textStartOffset: 0,
        textEndOffset: 13,
        timeStartMs: 0,
        timeEndMs: 1000,
      },
    ],
  });
  const job = runtime.jobs.enqueue(type, {
    materialId: material.material.id,
    translation: {
      source: {
        kind: 'subtitle_file',
        fileName: 'zh.srt',
        text: '1\n00:00:00,000 --> 00:00:01,000\n我们准备好了。',
      },
    },
  });
  const claimed = runtime.jobs.claim();
  expect(claimed?.id).toBe(job.id);
  return { material, job: claimed! };
}

function operations(job: NonNullable<ReturnType<Runtime['jobs']['claim']>>) {
  return {
    stopRequested: () => false,
    checkpoint: (key: string, value: unknown) =>
      runtime.jobs.checkpoint(job.id, key, value, job.runId),
    progress: () => undefined,
    finishStep: () => undefined,
    finishCurrentProgress: () => undefined,
    external: <T>(_step: string, operation: () => Promise<T>) => operation(),
  };
}

it.each(['local_transcribe', 'subtitle_ocr', 'source_import', 'url_import', 'align'] as const)(
  'flattens translation summary fields after %s source acquisition',
  async (type) => {
    const { material, job } = setupSourceTask(type);
    const revisionId = material.revision!.id;
    runtime.store.run(
      (state) => {
        const revision = state.materialRevisions?.find((item) => item.id === revisionId);
        if (revision) revision.translationCarryover = { carriedCount: 2, droppedCount: 1 };
      },
      { aggregate: 'revision', id: revisionId },
    );
    const imported = {
      revisionId,
      filledCount: 1,
      replacedCount: 0,
      keptCount: 0,
      conflictCount: 0,
      noCueCount: 0,
      unmatchedCues: [],
    };
    getJobHandler.mockReturnValue(async () => ({ materialId: material.material.id, revisionId }));
    runTranslationImport.mockResolvedValue(imported);

    await executeClaimedJob(runtime, defaultAdapters(dir), job, operations(job));

    expect(runTranslationImport).toHaveBeenCalledWith(
      expect.objectContaining({
        job: expect.objectContaining({
          checkpoints: expect.objectContaining({ translationImportSnapshot: expect.any(Object) }),
        }),
      }),
      revisionId,
      expect.objectContaining({ source: expect.objectContaining({ kind: 'subtitle_file' }) }),
    );
    expect(runtime.jobs.get(job.id)?.status).toBe('succeeded');
    expect(runtime.jobs.get(job.id)?.output).toMatchObject({
      translationImport: imported,
      translationCarryover: { carriedCount: 2, droppedCount: 1 },
      translationCarriedCount: 2,
      translationDroppedCount: 1,
      translationFilledCount: 1,
      translationReplacedCount: 0,
      translationKeptCount: 0,
      translationConflictCount: 0,
      translationNoCueCount: 0,
      translationUnmatchedCueCount: 0,
    });
  },
);

it('keeps the acquired revision and reports a Chinese retry reason when translation import fails', async () => {
  const { material, job } = setupSourceTask();
  const revisionId = material.revision!.id;
  getJobHandler.mockReturnValue(async () => ({ materialId: material.material.id, revisionId }));
  runTranslationImport.mockRejectedValue(new Error('caption track unavailable'));

  await executeClaimedJob(runtime, defaultAdapters(dir), job, operations(job));

  const saved = runtime.jobs.get(job.id)!;
  expect(saved.status).toBe('needs_review');
  expect(saved.stage).toBe('附加译文未能导入，原文已保留；可在文稿页重试。');
  expect(saved.output).toMatchObject({
    revisionId,
    needsReview: true,
    translationImportError: '附加译文未能导入，原文已保留；可在文稿页重试。',
    translationImport: {
      revisionId,
      filledCount: 0,
      replacedCount: 0,
      keptCount: 0,
      conflictCount: 0,
      noCueCount: 0,
      unmatchedCues: [],
    },
  });
  expect(saved.output).not.toHaveProperty('translationFilledCount');
  expect(saved.output).not.toHaveProperty('translationNoCueCount');
  expect(runtime.app.getMaterialDetail(material.material.id).revision?.id).toBe(revisionId);
});

it('rebuilds flat summary fields from checkpoints when a source task resumes', async () => {
  const { material, job } = setupSourceTask('subtitle_ocr');
  const revisionId = material.revision!.id;
  const sourceOutput = { materialId: material.material.id, revisionId };
  const imported = {
    revisionId,
    filledCount: 2,
    replacedCount: 1,
    keptCount: 3,
    conflictCount: 4,
    noCueCount: 5,
    unmatchedCues: [{ text: 'unmatched', timeStartMs: 500, timeEndMs: 600 }],
  };
  runtime.store.run(
    (state) => {
      const revision = state.materialRevisions?.find((item) => item.id === revisionId);
      if (revision) revision.translationCarryover = { carriedCount: 6, droppedCount: 7 };
    },
    { aggregate: 'revision', id: revisionId },
  );
  runtime.jobs.checkpoint(job.id, 'acquiredSourceOutput', sourceOutput, job.runId);
  runtime.jobs.checkpoint(job.id, 'translationImportOutput', imported, job.runId);
  const resumed = runtime.jobs.get(job.id)!;

  await executeClaimedJob(runtime, defaultAdapters(dir), resumed, operations(resumed));

  expect(getJobHandler).not.toHaveBeenCalled();
  expect(runTranslationImport).not.toHaveBeenCalled();
  expect(runtime.jobs.get(job.id)?.output).toMatchObject({
    translationImport: imported,
    translationCarriedCount: 6,
    translationDroppedCount: 7,
    translationFilledCount: 2,
    translationReplacedCount: 1,
    translationKeptCount: 3,
    translationConflictCount: 4,
    translationNoCueCount: 5,
    translationUnmatchedCueCount: 1,
  });
});

it('summarizes nested translation results without changing the nested objects', () => {
  const output = {
    translationCarryover: { carriedCount: 2, droppedCount: 1 },
    translationImport: {
      revisionId: 'revision-one',
      filledCount: 4,
      replacedCount: 2,
      keptCount: 1,
      conflictCount: 1,
      noCueCount: 3,
      unmatchedCues: [{ text: 'not mapped', timeStartMs: 10, timeEndMs: 20 }],
    },
  };

  const flattened = summarizeAcquiredTranslationOutput('local_transcribe', output);

  expect(flattened).toMatchObject({
    ...output,
    translationCarriedCount: 2,
    translationDroppedCount: 1,
    translationFilledCount: 4,
    translationReplacedCount: 2,
    translationKeptCount: 1,
    translationConflictCount: 1,
    translationNoCueCount: 3,
    translationUnmatchedCueCount: 1,
  });
  const reprocessInput = {
    ...(typeof flattened === 'object' && flattened !== null && !Array.isArray(flattened)
      ? flattened
      : {}),
    translationImportError: '字幕轨暂时无法读取',
  };
  const reprocessed = summarizeAcquiredTranslationOutput('local_transcribe', reprocessInput);
  expect(reprocessed).not.toHaveProperty('translationFilledCount');
  expect(reprocessed).not.toHaveProperty('translationUnmatchedCueCount');
  expect(reprocessed).toMatchObject({ translationImportError: '字幕轨暂时无法读取' });
  expect(summarizeAcquiredTranslationOutput('generate', output)).toBe(output);
});

it('omits empty import counts on failure while preserving carryover and bounding the error', () => {
  const output = {
    translationCarryover: { carriedCount: 2, droppedCount: 1 },
    translationImportError: 'e'.repeat(700),
    translationImport: {
      revisionId: 'revision-one',
      filledCount: 0,
      replacedCount: 0,
      keptCount: 0,
      conflictCount: 0,
      noCueCount: 0,
      unmatchedCues: [],
    },
  };

  expect(summarizeAcquiredTranslationOutput('subtitle_ocr', output)).toMatchObject({
    translationCarriedCount: 2,
    translationDroppedCount: 1,
    translationImportError: 'e'.repeat(500),
  });
  expect(summarizeAcquiredTranslationOutput('subtitle_ocr', output)).not.toHaveProperty(
    'translationFilledCount',
  );
});
