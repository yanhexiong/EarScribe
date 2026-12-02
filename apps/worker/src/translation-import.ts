import type {
  TranslationImportCue,
  TranslationImportOptions,
  TranslationImportSnapshot,
  TranslationImportSource,
  TranslationImportTaskInput,
  TranslationImportTaskOutput,
  TranslationOrigin,
} from '@listening/contracts';
import { z } from 'zod';
import {
  translationImportTaskInputSchema,
  translationImportOptionsSchema,
  revisionMetadata,
} from '@listening/runtime';
import type { JobContext } from './job-context.js';
import { jobAbortScope } from './job-abort-scope.js';
import { parseTranslationSubtitle } from './translation-import-parsing.js';
import { readOcrTranslationCues } from './translation-import-ocr.js';
import type { JobHandler } from './job-handler.js';

const snapshotSchema = z.object({
  revisionId: z.string().min(1),
  revisionVersion: z.number().int().positive(),
  translationVersions: z.record(z.string(), z.number().int().nonnegative().nullable()),
});
const cuesSchema = z.array(
  z.object({
    text: z.string(),
    timeStartMs: z.number().int().nullable(),
    timeEndMs: z.number().int().nullable(),
  }),
);
const outputSchema = z.object({
  revisionId: z.string(),
  filledCount: z.number().int().nonnegative(),
  replacedCount: z.number().int().nonnegative(),
  keptCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative().default(0),
  noCueCount: z.number().int().nonnegative(),
  unmatchedCues: cuesSchema,
});

/** Import one independent Chinese layer; all external work precedes the atomic domain write. */
export async function runTranslationImport(
  context: JobContext,
  revisionId: string,
  input: TranslationImportOptions,
): Promise<TranslationImportTaskOutput> {
  const options = translationImportOptionsSchema.parse(input);
  const signalScope = jobAbortScope(context.runtime, context.job);
  const { signal } = signalScope;
  try {
    signal.throwIfAborted();
    const cached = outputSchema.safeParse(
      context.runtime.jobs.getCheckpoint(context.job.id, 'translationImportOutput'),
    );
    if (cached.success && cached.data.revisionId === revisionId) return cached.data;
    const revision = revisionMetadata(context.runtime, revisionId);
    if (!revision) throw new Error('文稿修订不存在，无法导入译文。');
    const snapshot = importSnapshot(context, revisionId);
    const cues = await readOrPrepareCues(context, revisionId, revision.materialId, options, signal);
    signal.throwIfAborted();
    context.progress('translation-import-write', '匹配并保存译文', {
      detail: `正在按时间匹配 ${cues.length} 条中文字幕`,
    });
    const output = context.runtime.store.transaction(() => {
      signal.throwIfAborted();
      context.runtime.jobs.assertActive(context.job.id, context.job.runId);
      const result = context.runtime.app.importRevisionTranslations(
        revisionId,
        cues,
        options.overwrite ?? 'empty_only',
        sourceOrigin(options.source),
        snapshot.translationVersions,
        snapshot.revisionVersion,
      );
      context.checkpoint('translationImportOutput', result);
      return result;
    });
    context.finishStep('translation-import-write', '译文已保存');
    return output;
  } finally {
    signalScope.close();
  }
}

async function readOrPrepareCues(
  context: JobContext,
  revisionId: string,
  materialId: string,
  options: TranslationImportOptions,
  signal: AbortSignal,
): Promise<TranslationImportCue[]> {
  const cached = cuesSchema.safeParse(
    context.runtime.jobs.getCheckpoint(context.job.id, 'translationImportCues'),
  );
  if (cached.success) return cached.data;
  context.progress('translation-import-source', sourceLabel(options.source), {
    detail: '正在读取中文字幕',
  });
  const cues = await prepareCues(context, materialId, options.source, signal);
  signal.throwIfAborted();
  context.checkpoint('translationImportCues', cues);
  context.finishStep('translation-import-source', `${cues.length} 条中文字幕`);
  if (revisionId !== context.job.input.revisionId && context.job.type === 'translation_import')
    throw new Error('任务目标文稿已变化，请重新提交译文导入。');
  return cues;
}

async function prepareCues(
  context: JobContext,
  materialId: string,
  source: TranslationImportSource,
  signal: AbortSignal,
): Promise<TranslationImportCue[]> {
  if (source.kind === 'ocr') return readOcrTranslationCues(context, materialId, source, signal);
  const material = context.runtime.app.getMaterialDetail(materialId).material;
  return parseTranslationSubtitle(
    context.adapters.parser,
    source,
    material.sourceUrl,
    context.runtime.dir,
    signal,
  );
}

function importSnapshot(context: JobContext, revisionId: string): TranslationImportSnapshot {
  const saved = snapshotSchema.safeParse(
    context.runtime.jobs.getCheckpoint(context.job.id, 'translationImportSnapshot'),
  );
  if (saved.success && saved.data.revisionId === revisionId) return saved.data;
  const taskInput = translationImportTaskInputSchema.safeParse(context.job.input);
  if (taskInput.success && taskInput.data.revisionId === revisionId) {
    const { expectedTranslationVersions, expectedRevisionVersion } = taskInput.data;
    if (expectedTranslationVersions && expectedRevisionVersion !== undefined) {
      const snapshot = {
        revisionId,
        revisionVersion: expectedRevisionVersion,
        translationVersions: expectedTranslationVersions,
      };
      context.checkpoint('translationImportSnapshot', snapshot);
      return snapshot;
    }
  }
  const snapshot = context.runtime.app.captureTranslationImportSnapshot(revisionId);
  context.checkpoint('translationImportSnapshot', snapshot);
  return snapshot;
}

function sourceOrigin(source: TranslationImportSource): TranslationOrigin {
  switch (source.kind) {
    case 'subtitle_file':
      return { kind: 'subtitle_file', fileName: source.fileName };
    case 'caption_track':
      return { kind: 'caption_track', trackLanguage: source.trackLanguage };
    case 'ocr':
      return { kind: 'ocr' };
  }
}

function sourceLabel(source: TranslationImportSource): string {
  switch (source.kind) {
    case 'subtitle_file':
      return '读取字幕文件';
    case 'caption_track':
      return '下载平台字幕';
    case 'ocr':
      return '识别画面中文字幕';
  }
}

export const runTranslationImportTask: JobHandler = async (context) => {
  const input: TranslationImportTaskInput = translationImportTaskInputSchema.parse(
    context.job.input,
  );
  return runTranslationImport(context, input.revisionId, {
    source: input.source,
    overwrite: input.overwrite,
  });
};
