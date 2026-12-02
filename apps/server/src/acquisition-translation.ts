import type { TranslationImportOptions } from '@listening/contracts';
import { translationImportOptionsSchema, type Runtime } from '@listening/runtime';
import { DomainError } from '@listening/domain';

export function parseTranslationFormField(
  value: string | undefined,
): TranslationImportOptions | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new DomainError('validation_error', '译文来源参数格式无效');
  }
  return translationImportOptionsSchema.parse(parsed);
}

export function parseKeepTranslationsFormField(value: string | undefined): boolean {
  if (value === undefined || value === 'true') return true;
  if (value === 'false') return false;
  throw new DomainError('validation_error', '译文保留选项必须是 true 或 false');
}

export function enqueueTranslationImport(
  runtime: Runtime,
  revisionId: string,
  rawOptions: TranslationImportOptions,
): string {
  const options = translationImportOptionsSchema.parse(rawOptions);
  const snapshot = runtime.app.captureTranslationImportSnapshot(revisionId);
  return runtime.jobs.enqueue('translation_import', {
    revisionId,
    ...options,
    expectedTranslationVersions: snapshot.translationVersions,
    expectedRevisionVersion: snapshot.revisionVersion,
  }).id;
}
