import type {
  TaskFailureDetails,
  TaskProgress,
  TaskRecord,
  TaskSummary,
} from '@listening/contracts';
import {
  sanitizeTaskProgress,
  taskDiagnosticSanitizer,
  taskErrorSummary,
  taskFailureDetails,
  type SanitizeTaskDiagnostic,
} from '@listening/runtime';

const sanitizeDefault = taskDiagnosticSanitizer();

function safelyVisibleInput(input: Record<string, unknown>): Record<string, unknown> {
  const result = structuredClone(input);
  const mediaUpload = result.mediaUpload;
  const documentUpload = result.documentUpload;
  const uploadFile = result.uploadFile;
  delete result.mediaUpload;
  delete result.documentUpload;
  delete result.uploadFile;
  if (typeof mediaUpload === 'string') result.hasMediaUpload = true;
  if (typeof documentUpload === 'string') result.hasDocumentUpload = true;
  if (typeof uploadFile === 'string') result.hasDocumentUpload = true;
  return result;
}

function hideSignedUploadUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(hideSignedUploadUrls);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !['uploadUrl', 'signedUploadUrl'].includes(key))
      .map(([key, item]) => [key, hideSignedUploadUrls(item)]),
  );
}

/** Checkpoints the task API shows; OCR frame and crop caches stay internal (MBs per job). */
export const VISIBLE_CHECKPOINTS = [
  'externalPending',
  'ocrTaskRef',
  'ocrRetries',
  'ocrWarnings',
  'ocrCleanup',
  'subtitleDeduplication',
  'subtitleWordVotes',
] as const;

export function publicTask<T extends TaskRecord>(
  task: T,
  sanitize: SanitizeTaskDiagnostic = sanitizeDefault,
): T {
  const visible = structuredClone({
    ...task,
    checkpoints: Object.fromEntries(
      VISIBLE_CHECKPOINTS.filter((key) => key in task.checkpoints).map((key) => [
        key,
        task.checkpoints[key],
      ]),
    ),
  });
  visible.input = safelyVisibleInput(visible.input) as T['input'];
  visible.history = visible.history.map((run) => ({
    ...run,
    input: safelyVisibleInput(run.input) as T['input'],
    stage: sanitize(run.stage),
    error: run.error === undefined ? undefined : sanitize(run.error),
    failure: run.status === 'failed' ? publicFailure(run, sanitize) : undefined,
    progress: sanitizeTaskProgress(run.progress, sanitize),
  }));
  visible.failure = visible.status === 'failed' ? publicFailure(task, sanitize) : undefined;
  visible.stage = sanitize(visible.stage);
  if (visible.error !== undefined) visible.error = sanitize(visible.error);
  visible.progress = sanitizeTaskProgress(visible.progress, sanitize);
  visible.events = visible.events.map((event) => ({
    ...event,
    ...(event.message === undefined ? {} : { message: sanitize(event.message) }),
  }));
  visible.checkpoints = hideSignedUploadUrls(visible.checkpoints) as T['checkpoints'];
  if (visible.checkpoints.ocrWarnings !== undefined)
    visible.checkpoints.ocrWarnings = sanitizeDiagnosticTree(
      visible.checkpoints.ocrWarnings,
      sanitize,
    );
  if (visible.output && typeof visible.output === 'object' && !Array.isArray(visible.output)) {
    const output = visible.output as Record<string, unknown>;
    if (typeof output.translationImportError === 'string')
      output.translationImportError = sanitize(output.translationImportError);
    if (output.warnings !== undefined)
      output.warnings = sanitizeDiagnosticTree(output.warnings, sanitize);
  }
  if (
    visible.type === 'ocr_import' &&
    visible.status === 'cancelled' &&
    (visible.checkpoints.externalPending || visible.checkpoints.ocrTaskRef)
  )
    visible.stage = '本地任务已停止；已提交的 OCR 可能仍在服务端处理。';
  return visible;
}

function publicFailure(
  item: {
    failure?: TaskFailureDetails;
    error?: string;
    stage: string;
    progress?: TaskProgress;
    updatedAt: string;
    finishedAt?: string;
  },
  sanitize: SanitizeTaskDiagnostic,
): TaskFailureDetails {
  const current = item.progress?.steps.find((step) => step.key === item.progress?.currentStepKey);
  const stage = item.failure?.stage || current?.label || item.stage;
  const legacy = {
    message: item.error,
    stderr:
      current?.status === 'failed' || current?.status === 'warning' ? current.detail : undefined,
  };
  const at = item.failure?.at;
  return taskFailureDetails(
    item.failure ?? legacy,
    {
      stage,
      at:
        typeof at === 'string' && Number.isFinite(Date.parse(at))
          ? at
          : (item.finishedAt ?? item.updatedAt),
    },
    sanitize,
  );
}

function sanitizeDiagnosticTree(value: unknown, sanitize: SanitizeTaskDiagnostic): unknown {
  if (typeof value === 'string') return sanitize(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeDiagnosticTree(item, sanitize));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, sanitizeDiagnosticTree(item, sanitize)]),
  );
}

export function publicTaskSummary(
  task: TaskSummary,
  sanitize: SanitizeTaskDiagnostic = sanitizeDefault,
): TaskSummary {
  const output = task.outputSummary;
  const translationError = output?.fields?.translationImportError;
  return {
    ...task,
    stage: sanitize(task.stage),
    ...(task.error === undefined ? {} : { error: taskErrorSummary(task.error, sanitize) }),
    ...(task.progress ? { progress: sanitizeTaskProgress(task.progress, sanitize) } : {}),
    ...(output && typeof translationError === 'string'
      ? {
          outputSummary: {
            ...output,
            fields: { ...output.fields, translationImportError: sanitize(translationError) },
          },
        }
      : {}),
  };
}
