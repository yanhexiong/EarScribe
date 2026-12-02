import {
  taskTranslationSummaryCountFields,
  type TaskOutputSummaryField,
  type TranslationImportOptions,
  type TranslationImportTaskOutput,
} from '@listening/contracts';
import { translationImportOptionsSchema, type Runtime } from '@listening/runtime';
import { z } from 'zod';
import type { JobContext } from './job-context.js';
import { runTranslationImport } from './translation-import.js';

const translationStep = 'acquired-translation';
const sourceJobTypes = new Set([
  'align',
  'local_import',
  'local_transcribe',
  'ocr_import',
  'process_text',
  'source_import',
  'subtitle_ocr',
  'url_import',
]);

interface RevisionJobOutput extends Record<string, unknown> {
  revisionId?: string;
  needsReview?: boolean;
  warnings?: unknown;
}

const snapshotSchema = z.object({
  revisionId: z.string().min(1),
  revisionVersion: z.number().int().positive(),
  translationVersions: z.record(z.string(), z.number().int().positive().nullable()),
});
const translationOutputSchema = z.object({
  revisionId: z.string().min(1),
  filledCount: z.number().int().nonnegative(),
  replacedCount: z.number().int().nonnegative(),
  keptCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  noCueCount: z.number().int().nonnegative(),
  unmatchedCues: z.array(
    z.object({
      text: z.string(),
      timeStartMs: z.number().int().nonnegative().nullable(),
      timeEndMs: z.number().int().nonnegative().nullable(),
    }),
  ),
});
const carryoverSummarySchema = z.object({
  carriedCount: z.number().int().nonnegative(),
  droppedCount: z.number().int().nonnegative(),
});
const acquiredTranslationSummaryKeys = [
  ...taskTranslationSummaryCountFields,
  'translationImportError',
] as const;

export function summarizeAcquiredTranslationOutput(type: string, rawOutput: unknown): unknown {
  if (!sourceJobTypes.has(type)) return rawOutput;
  const parsed = z.record(z.string(), z.unknown()).safeParse(rawOutput);
  if (!parsed.success) return rawOutput;
  const output = parsed.data;
  const cleanOutput = { ...output };
  for (const key of acquiredTranslationSummaryKeys) delete cleanOutput[key];
  const carryover = carryoverSummarySchema.safeParse(output.translationCarryover).data;
  const imported = translationOutputSchema.safeParse(output.translationImport).data;
  const importError =
    typeof output.translationImportError === 'string'
      ? output.translationImportError.slice(0, 500)
      : undefined;
  const summary: Partial<Record<TaskOutputSummaryField, number | string>> = {
    ...(carryover
      ? {
          translationCarriedCount: carryover.carriedCount,
          translationDroppedCount: carryover.droppedCount,
        }
      : {}),
    ...(importError !== undefined
      ? { translationImportError: importError }
      : imported
        ? {
            translationFilledCount: imported.filledCount,
            translationReplacedCount: imported.replacedCount,
            translationKeptCount: imported.keptCount,
            translationConflictCount: imported.conflictCount,
            translationNoCueCount: imported.noCueCount,
            translationUnmatchedCueCount: imported.unmatchedCues.length,
          }
        : {}),
  };
  return { ...cleanOutput, ...summary };
}

export async function importAcquiredTranslation(
  context: JobContext,
  rawOutput: unknown,
): Promise<unknown> {
  if (!sourceJobTypes.has(context.job.type)) return rawOutput;
  const output = addCarryoverSummary(context.runtime, readRevisionOutput(rawOutput));
  const rawOptions = context.job.input.translation;
  if (rawOptions === undefined) return output;
  if (!output.revisionId)
    return withTranslationFailure(output, null, '获取的文稿没有创建修订，无法附加译文。');

  const priorResult = readCheckpointResult(context.job.checkpoints.translationImportOutput);
  if (priorResult?.revisionId === output.revisionId)
    return { ...output, translationImport: priorResult };

  try {
    const options = translationImportOptionsSchema.parse(rawOptions);
    const snapshot = captureSnapshot(context.runtime, context, output.revisionId);
    const importContext = withTranslationSnapshot(context, snapshot);
    context.progress(translationStep, '导入中文译文');
    const result = await runTranslationImport(importContext, output.revisionId, options);
    context.checkpoint('translationImportOutput', result);
    context.finishStep(translationStep, '译文导入完成', 'completed');
    return { ...output, translationImport: result };
  } catch (error) {
    if (context.stopRequested) throw error;
    const message = '附加译文未能导入，原文已保留；可在文稿页重试。';
    context.checkpoint('translationImportFailure', { revisionId: output.revisionId, message });
    context.finishCurrentProgress('failed', message);
    context.finishStep(translationStep, message, 'failed');
    context.progress('acquired-translation-review', '译文导入需要重试', { detail: message });
    return withTranslationFailure(output, emptyCounts(output.revisionId), message);
  }
}

function readRevisionOutput(value: unknown): RevisionJobOutput {
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  if (!parsed.success) return { needsReview: true };
  const output = parsed.data;
  return {
    ...output,
    ...(typeof output.revisionId === 'string' ? { revisionId: output.revisionId } : {}),
    ...(typeof output.needsReview === 'boolean' ? { needsReview: output.needsReview } : {}),
    ...(Array.isArray(output.warnings) ? { warnings: output.warnings } : {}),
  };
}

function captureSnapshot(runtime: Runtime, context: JobContext, revisionId: string) {
  const previous = snapshotSchema.safeParse(context.job.checkpoints.translationImportSnapshot).data;
  if (previous?.revisionId === revisionId) return previous;
  const snapshot = runtime.app.captureTranslationImportSnapshot(revisionId);
  context.checkpoint('translationImportSnapshot', snapshot);
  return snapshot;
}

function withTranslationSnapshot(
  context: JobContext,
  snapshot: z.infer<typeof snapshotSchema>,
): JobContext {
  const job = {
    ...context.job,
    checkpoints: { ...context.job.checkpoints, translationImportSnapshot: snapshot },
  };
  return {
    runtime: context.runtime,
    adapters: context.adapters,
    job,
    get stopRequested() {
      return context.stopRequested;
    },
    textProcessingConfig: () => context.textProcessingConfig(),
    ingestionParser: () => context.ingestionParser(),
    materialProcessingOptions: () => context.materialProcessingOptions(),
    materialProcessingConfig: () => context.materialProcessingConfig(),
    authoringProgress: () => context.authoringProgress(),
    checkpoint: (key, value) => context.checkpoint(key, value),
    progress: (key, label, patch) => context.progress(key, label, patch),
    finishStep: (key, detail, status) => context.finishStep(key, detail, status),
    finishCurrentProgress: (status, detail) => context.finishCurrentProgress(status, detail),
    external: (step, operation) => context.external(step, operation),
    onSuccess: (callback) => context.onSuccess(callback),
  };
}

function readCheckpointResult(value: unknown): TranslationImportTaskOutput | undefined {
  return translationOutputSchema.safeParse(value).data;
}

function withTranslationFailure(
  output: RevisionJobOutput,
  result: TranslationImportTaskOutput | null,
  message: string,
): RevisionJobOutput {
  return {
    ...output,
    needsReview: true,
    translationImport: result ?? emptyCounts(output.revisionId ?? ''),
    translationImportError: message,
    warnings: [...(Array.isArray(output.warnings) ? output.warnings : []), message],
  };
}

function addCarryoverSummary(runtime: Runtime, output: RevisionJobOutput): RevisionJobOutput {
  if (!output.revisionId) return output;
  const state = runtime.store.read({
    aggregate: 'revisions',
    ids: [output.revisionId],
    metadataOnly: true,
  });
  const revision = state.materialRevisions.find((item) => item.id === output.revisionId);
  return revision?.translationCarryover
    ? { ...output, translationCarryover: revision.translationCarryover }
    : output;
}

function emptyCounts(revisionId: string): TranslationImportTaskOutput {
  return {
    revisionId,
    filledCount: 0,
    replacedCount: 0,
    keptCount: 0,
    conflictCount: 0,
    noCueCount: 0,
    unmatchedCues: [],
  };
}
