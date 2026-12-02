import type { RecordDecodeContext } from '@listening/storage';
import type { BackupRecord } from '../backup.js';
import type { ImportAsset } from '../import-assets.js';
import {
  boolean,
  finiteNumber,
  nonemptyString,
  nonnegativeInteger,
  nullableNumber,
  nullableString,
  object,
  oneOf,
  string,
  stringArray,
  timestamp,
} from './common.js';

export interface RestoreRecord {
  id: string;
  status: 'validated';
  createdAt: string;
  materialCount: number;
  attemptCount: number;
  mediaCount: number;
  sourceCreatedAt: string;
}

export interface LocalImportRecord {
  materialId: string;
  revisionId?: string;
  needsReview: boolean;
  warnings: string[];
  reused?: boolean;
}

export interface StoredSourceCandidate {
  id: string;
  sourceId: string;
  sourceItemId: string;
  title: string;
  url: string;
  description: string | null;
  difficulty: string | null;
  durationMs: number | null;
  transcriptAvailable: boolean;
  metadata: Record<string, string | number | boolean | null>;
}

export function decodeBackupRecord(value: unknown, context: RecordDecodeContext): BackupRecord {
  const source = object(value, context, 'backup');
  return {
    ...source,
    id: nonemptyString(source.id, context, 'id'),
    filename: nonemptyString(source.filename, context, 'filename'),
    createdAt: timestamp(source.createdAt, context, 'createdAt'),
    size: nonnegativeInteger(source.size, context, 'size'),
    downloadUrl: nonemptyString(source.downloadUrl, context, 'downloadUrl'),
  };
}

export function decodeRestoreRecord(value: unknown, context: RecordDecodeContext): RestoreRecord {
  const source = object(value, context, 'restore');
  return {
    ...source,
    id: nonemptyString(source.id, context, 'id'),
    status: oneOf(source.status, ['validated'] as const, context, 'status'),
    createdAt: timestamp(source.createdAt, context, 'createdAt'),
    materialCount: nonnegativeInteger(source.materialCount, context, 'materialCount'),
    attemptCount: nonnegativeInteger(source.attemptCount, context, 'attemptCount'),
    mediaCount: nonnegativeInteger(source.mediaCount, context, 'mediaCount'),
    sourceCreatedAt: timestamp(source.sourceCreatedAt, context, 'sourceCreatedAt'),
  };
}

export function decodeImportAsset(value: unknown, context: RecordDecodeContext): ImportAsset {
  const source = object(value, context, 'importAsset');
  const kind = oneOf(
    source.kind,
    ['audio', 'video', 'subtitle', 'document'] as const,
    context,
    'kind',
  );
  const result: ImportAsset = {
    ...source,
    id: nonemptyString(source.id, context, 'id'),
    filename: nonemptyString(source.filename, context, 'filename'),
    originalName: nonemptyString(source.originalName, context, 'originalName'),
    kind,
    size: nonnegativeInteger(source.size, context, 'size'),
    sha256: nonemptyString(source.sha256, context, 'sha256'),
    createdAt: timestamp(source.createdAt, context, 'createdAt'),
  };
  if (!/^[a-f0-9]{64}$/u.test(result.sha256))
    throw new Error(`${context.collection}/${context.id} importAsset.sha256 格式无效`);
  if (source.taskId !== undefined) result.taskId = nonemptyString(source.taskId, context, 'taskId');
  return result;
}

export function decodeLocalImportRecord(
  value: unknown,
  context: RecordDecodeContext,
): LocalImportRecord {
  const source = object(value, context, 'localImport');
  const result: LocalImportRecord = {
    ...source,
    materialId: nonemptyString(source.materialId, context, 'materialId'),
    needsReview: boolean(source.needsReview, context, 'needsReview'),
    warnings: stringArray(source.warnings, context, 'warnings'),
  };
  if (source.revisionId !== undefined)
    result.revisionId = nonemptyString(source.revisionId, context, 'revisionId');
  if (source.reused !== undefined) result.reused = boolean(source.reused, context, 'reused');
  return result;
}

export function decodeStoredSourceCandidate(
  value: unknown,
  context: RecordDecodeContext,
): StoredSourceCandidate {
  const source = object(value, context, 'candidate');
  return {
    ...source,
    id: nonemptyString(source.id, context, 'id'),
    sourceId: nonemptyString(source.sourceId, context, 'sourceId'),
    sourceItemId: nonemptyString(source.sourceItemId, context, 'sourceItemId'),
    title: nonemptyString(source.title, context, 'title'),
    url: nonemptyString(source.url, context, 'url'),
    description: nullableString(source.description, context, 'description'),
    difficulty: nullableString(source.difficulty, context, 'difficulty'),
    durationMs: nullableNumber(source.durationMs, context, 'durationMs'),
    transcriptAvailable: boolean(source.transcriptAvailable, context, 'transcriptAvailable'),
    metadata: decodeScalarMetadata(source.metadata, context),
  };
}

export function validateSourceEvidence(
  value: unknown,
  context: RecordDecodeContext,
): Record<string, unknown> {
  const source = object(value, context, 'sourceEvidence');
  nonemptyString(source.kind, context, 'kind');
  if (source.materialId !== undefined) nonemptyString(source.materialId, context, 'materialId');
  if (source.taskId !== undefined) nonemptyString(source.taskId, context, 'taskId');
  if (source.sourceUrl !== undefined) nullableString(source.sourceUrl, context, 'sourceUrl');
  if (source.sourceItemId !== undefined)
    nullableString(source.sourceItemId, context, 'sourceItemId');
  if (source.audioMediaId !== undefined)
    nullableString(source.audioMediaId, context, 'audioMediaId');
  return source;
}

export function validateMaintenance(
  value: unknown,
  context: RecordDecodeContext,
): Record<string, unknown> {
  const source = object(value, context, 'maintenance');
  if (source.processId !== undefined) positiveInteger(source.processId, context, 'processId');
  if (source.startedAt !== undefined) timestamp(source.startedAt, context, 'startedAt');
  if (source.processId === undefined && source.startedAt === undefined)
    throw new Error(`${context.collection}/${context.id} maintenance 缺少进程或开始时间`);
  return source;
}

export function validateSessionEvent(
  value: unknown,
  context: RecordDecodeContext,
): Record<string, unknown> {
  const source = object(value, context, 'sessionEvent');
  nonemptyString(source.id, context, 'id');
  if (source.sessionId !== undefined) nonemptyString(source.sessionId, context, 'sessionId');
  if (source.type !== undefined)
    oneOf(
      source.type,
      ['replay', 'rate_change', 'skip', 'answer_review'] as const,
      context,
      'type',
    );
  if (source.at !== undefined) timestamp(source.at, context, 'at');
  return source;
}

export function validateProcessingReport(
  value: unknown,
  context: RecordDecodeContext,
): Record<string, unknown> {
  const source = object(value, context, 'processingReport');
  object(source.config, context, 'config');
  if (source.sourceRevisionId !== null)
    nonemptyString(source.sourceRevisionId, context, 'sourceRevisionId');
  nonnegativeInteger(source.metadataCount, context, 'metadataCount');
  nonnegativeInteger(source.bodySegmentCount, context, 'bodySegmentCount');
  nonnegativeInteger(source.removedBlankCount, context, 'removedBlankCount');
  stringArray(source.warnings, context, 'warnings');
  return source;
}

export function validateSessionSummary(
  value: unknown,
  context: RecordDecodeContext,
): Record<string, unknown> {
  const source = object(value, context, 'sessionSummary');
  nonemptyString(source.sessionId, context, 'sessionId');
  nonnegativeInteger(source.stateVersion, context, 'stateVersion');
  timestamp(source.createdAt, context, 'createdAt');
  object(source.output, context, 'output');
  return source;
}

function decodeScalarMetadata(
  value: unknown,
  context: RecordDecodeContext,
): Record<string, string | number | boolean | null> {
  const source = object(value, context, 'metadata');
  const result: Record<string, string | number | boolean | null> = {};
  for (const [key, item] of Object.entries(source)) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') {
      defineMetadataValue(result, key, item);
    } else if (typeof item === 'number' && Number.isFinite(item)) {
      defineMetadataValue(result, key, item);
    } else {
      throw new Error(`${context.collection}/${context.id} metadata.${key} 类型无效`);
    }
  }
  return result;
}

function defineMetadataValue(
  target: Record<string, string | number | boolean | null>,
  key: string,
  value: string | number | boolean | null,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function positiveInteger(value: unknown, context: RecordDecodeContext, path: string): number {
  const result = nonnegativeInteger(value, context, path);
  if (result > 0) return result;
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path} 必须为正整数`);
}
