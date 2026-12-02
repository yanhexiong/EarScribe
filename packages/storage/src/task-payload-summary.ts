import { Buffer } from 'node:buffer';
import type { TaskPayloadSummary, TaskPayloadSummaryArray } from '@listening/contracts';
import {
  taskOutputSummaryArrays,
  taskOutputSummaryFields,
  taskTranslationSummaryCountFields,
} from '@listening/contracts';
import {
  isJsonRecord,
  parseJson,
  requireNonnegativeInteger,
  requireRecord,
  stringifyJson,
} from './record-json.js';
import type { RecordPayloadKind } from './record-types.js';

export function summarizePayload(
  kind: RecordPayloadKind,
  key: string,
  value: unknown,
): TaskPayloadSummary {
  const json = stringifyJson(value, '任务载荷');
  const summary: TaskPayloadSummary = {
    shape: jsonShape(value),
    byteLength: Buffer.byteLength(json),
  };
  if (kind === 'history') {
    if (!Array.isArray(value)) throw new Error('任务 history 必须是数组');
    summary.arrayLengths = { items: value.length };
  } else if (kind === 'output') {
    summarizeOutput(value, summary);
  } else {
    summarizeCheckpoint(key, value, summary);
  }
  return summary;
}

export function decodePayloadSummary(
  summaryJson: string,
  kind: RecordPayloadKind,
  key: string,
  byteLength: number,
): TaskPayloadSummary {
  return decodeSummary(parseJson(summaryJson, '任务载荷摘要'), kind, key, byteLength);
}

function summarizeOutput(value: unknown, summary: TaskPayloadSummary): void {
  if (typeof value === 'boolean') summary.booleanValue = value;
  if (!isJsonRecord(value)) return;

  const fields: NonNullable<TaskPayloadSummary['fields']> = {};
  for (const key of taskOutputSummaryFields) {
    const field = value[key];
    if (field === undefined) continue;
    if (taskTranslationSummaryCountFields.some((countField) => countField === key)) {
      if (typeof field !== 'number' || !Number.isSafeInteger(field) || field < 0) continue;
    } else if (key === 'translationImportError' && typeof field !== 'string') {
      continue;
    }
    if (
      field !== null &&
      typeof field !== 'string' &&
      typeof field !== 'number' &&
      typeof field !== 'boolean'
    )
      continue;
    if (typeof field === 'number' && (!Number.isSafeInteger(field) || field < 0)) continue;
    fields[key] =
      key === 'translationImportError' && typeof field === 'string' ? field.slice(0, 500) : field;
  }
  if (Object.keys(fields).length) summary.fields = fields;

  const arrayLengths: NonNullable<TaskPayloadSummary['arrayLengths']> = {};
  for (const key of taskOutputSummaryArrays) {
    const field = value[key];
    if (Array.isArray(field)) arrayLengths[key] = field.length;
  }
  if (Object.keys(arrayLengths).length) summary.arrayLengths = arrayLengths;
}

function summarizeCheckpoint(key: string, value: unknown, summary: TaskPayloadSummary): void {
  if (key === 'externalPending' && typeof value === 'boolean') {
    summary.booleanValue = value;
    return;
  }
  if ((key === 'ocrRetries' || key === 'ocrWarnings') && Array.isArray(value)) {
    summary.arrayLengths = { items: value.length };
    return;
  }
  if (!isJsonRecord(value)) return;

  if (key === 'ocrCleanup') {
    const arrayLengths: NonNullable<TaskPayloadSummary['arrayLengths']> = {};
    if (Array.isArray(value.removed)) arrayLengths.removed = value.removed.length;
    if (Array.isArray(value.repairs)) arrayLengths.repairs = value.repairs.length;
    if (Object.keys(arrayLengths).length) summary.arrayLengths = arrayLengths;
  } else if (key === 'subtitleDeduplication' || key === 'subtitleWordVotes') {
    if (Array.isArray(value.changes)) summary.arrayLengths = { changes: value.changes.length };
  }
}

function decodeSummary(
  value: unknown,
  kind: RecordPayloadKind,
  key: string,
  byteLength: number,
): TaskPayloadSummary {
  const source = requireRecord(value, '任务载荷摘要');
  const shape = requireShape(source.shape);
  const storedLength = requireNonnegativeInteger(source.byteLength, '任务载荷摘要长度');
  if (storedLength !== byteLength) throw new Error('任务载荷摘要长度与载荷不一致');
  const result: TaskPayloadSummary = { shape, byteLength: storedLength };
  if (source.booleanValue !== undefined) {
    if (typeof source.booleanValue !== 'boolean') throw new Error('任务载荷摘要布尔值无效');
    if (kind === 'checkpoint' && key !== 'externalPending')
      throw new Error('任务检查点摘要包含未允许的布尔值');
    result.booleanValue = source.booleanValue;
  }

  const fields =
    source.fields === undefined ? undefined : requireRecord(source.fields, '载荷摘要 fields');
  if (fields) {
    if (kind !== 'output') throw new Error('任务检查点摘要包含未允许的字段');
    const safeFields: NonNullable<TaskPayloadSummary['fields']> = {};
    for (const field of taskOutputSummaryFields) {
      const item = fields[field];
      if (item === undefined) continue;
      if (taskTranslationSummaryCountFields.some((countField) => countField === field)) {
        if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0) continue;
      } else if (field === 'translationImportError' && typeof item !== 'string') {
        continue;
      }
      if (
        item !== null &&
        typeof item !== 'string' &&
        typeof item !== 'number' &&
        typeof item !== 'boolean'
      )
        throw new Error(`任务输出摘要字段无效：${field}`);
      if (typeof item === 'number' && !Number.isFinite(item))
        throw new Error(`任务输出摘要字段无效：${field}`);
      safeFields[field] =
        field === 'translationImportError' && typeof item === 'string' ? item.slice(0, 500) : item;
    }
    result.fields = safeFields;
  }

  const lengths =
    source.arrayLengths === undefined
      ? undefined
      : requireRecord(source.arrayLengths, '载荷摘要 arrayLengths');
  if (lengths) {
    const safeLengths: NonNullable<TaskPayloadSummary['arrayLengths']> = {};
    for (const field of allowedArrayLengths(kind, key)) {
      const item = lengths[field];
      if (item !== undefined)
        safeLengths[field] = requireNonnegativeInteger(item, `载荷摘要 ${field}`);
    }
    result.arrayLengths = safeLengths;
  }
  return result;
}

function allowedArrayLengths(
  kind: RecordPayloadKind,
  key: string,
): readonly TaskPayloadSummaryArray[] {
  if (kind === 'output') return taskOutputSummaryArrays;
  if (kind === 'history') return ['items'];
  if (key === 'ocrRetries' || key === 'ocrWarnings') return ['items'];
  if (key === 'ocrCleanup') return ['removed', 'repairs'];
  if (key === 'subtitleDeduplication' || key === 'subtitleWordVotes') return ['changes'];
  return [];
}

function requireShape(value: unknown): TaskPayloadSummary['shape'] {
  if (
    value === 'object' ||
    value === 'array' ||
    value === 'string' ||
    value === 'number' ||
    value === 'boolean' ||
    value === 'null'
  )
    return value;
  throw new Error('任务载荷摘要 shape 无效');
}

function jsonShape(value: unknown): TaskPayloadSummary['shape'] {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (isJsonRecord(value)) return 'object';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  throw new Error('任务载荷不是有效的 JSON 值');
}
