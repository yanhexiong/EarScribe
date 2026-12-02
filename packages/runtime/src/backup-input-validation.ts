import { DomainError } from '@listening/domain';
import { z } from 'zod';

const objectRecordSchema = z.object({}).passthrough();
const entityArraySchema = z.array(objectRecordSchema);

const stateSchema = z
  .object({
    learners: entityArraySchema,
    materials: entityArraySchema,
    materialRevisions: entityArraySchema,
    segments: entityArraySchema,
    exercises: entityArraySchema,
    exerciseVersions: entityArraySchema,
    blanks: entityArraySchema,
    sessions: entityArraySchema,
    sessionDrafts: entityArraySchema,
    attempts: entityArraySchema,
    attemptCorrections: entityArraySchema,
    learningItems: entityArraySchema,
    errorObservations: entityArraySchema,
    errorAnalyses: entityArraySchema,
    reviewCards: entityArraySchema,
    reviewAttempts: entityArraySchema,
    reviewEvents: entityArraySchema,
    idempotencyReceipts: entityArraySchema,
    translations: entityArraySchema.optional(),
  })
  .passthrough();

const snapshotSchema = z
  .object({
    state: stateSchema,
    records: z.array(
      z
        .object({
          collection: z.string(),
          id: z.string(),
          json: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const manifestSchema = z
  .object({
    schemaVersion: z.unknown(),
    createdAt: z.string(),
    snapshot: snapshotSchema,
    assets: z.array(
      z
        .object({
          directory: z.string(),
          filename: z.string(),
          sha256: z.string(),
          size: z.number(),
        })
        .passthrough(),
    ),
    parserRules: z.unknown().optional(),
  })
  .passthrough();

export type BackupManifestInput = z.infer<typeof manifestSchema>;

export function parseBackupManifestText(text: string): BackupManifestInput {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw invalidBackup('备份清单不是有效的 JSON 文件');
    throw error;
  }

  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success) throw invalidBackup('备份清单的数据结构不完整或格式无效');
  return parsed.data;
}

export function parseBackupRecordJson(json: string, collection: string, id: string): unknown {
  try {
    return JSON.parse(json);
  } catch (error) {
    if (error instanceof SyntaxError)
      throw invalidBackup(`备份记录 ${collection}/${id} 的 JSON 格式无效`);
    throw error;
  }
}

export function invalidBackup(message: string): DomainError {
  return new DomainError('validation_error', message);
}
