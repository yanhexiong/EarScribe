import { Buffer } from 'node:buffer';
import type { TaskInputSummary, TaskPayloadSummary, TaskStatus } from '@listening/contracts';
import { decodePayloadSummary, summarizePayload } from './task-payload-summary.js';
import { parseTaskInputSummary } from '@listening/contracts';
import {
  isJsonRecord,
  nullableString,
  parseJsonValue,
  requireNonnegativeInteger,
  requireRecord,
  requireJsonObject,
  stringifyJson,
  type JsonValue,
  type JsonRecord,
} from './record-json.js';
import type {
  EncodedRecord,
  EncodedRecordPayload,
  RecordIndex,
  RecordMetadata,
  RecordPayloadKind,
  RecordPayloadMetadata,
  RecordPayloadMetadataRow,
} from './record-types.js';

export type {
  EncodedRecord,
  EncodedRecordPayload,
  RecordIndex,
  RecordMetadata,
  RecordPayloadKind,
  RecordPayloadMetadata,
  RecordPayloadMetadataRow,
} from './record-types.js';

export function encodeRecord(collection: string, id: string, value: unknown): EncodedRecord {
  const record = isJsonRecord(value) ? value : undefined;
  if (collection !== 'jobs') {
    return {
      json: stringifyJson(value, '记录'),
      index: indexFromRecord(record),
      payloads: [],
    };
  }

  const job = validateNewJobRecord(requireRecord(value, '任务记录'), id);
  const jsonRecord: JsonRecord = { ...job };
  const payloads: EncodedRecordPayload[] = [];
  let checkpointPosition = 0;
  for (const [key, checkpoint] of Object.entries(job.checkpoints)) {
    if (checkpoint === undefined) continue;
    payloads.push(encodePayload('jobs', id, 'checkpoint', key, checkpoint, checkpointPosition++));
  }
  if (job.output !== undefined)
    payloads.push(encodePayload('jobs', id, 'output', '', job.output, 0));
  payloads.push(encodePayload('jobs', id, 'history', '', job.history, 0));
  delete jsonRecord.checkpoints;
  delete jsonRecord.output;
  delete jsonRecord.history;

  return {
    json: stringifyJson(jsonRecord, '任务记录'),
    index: {
      ...indexFromRecord(job),
      inputSummaryJson: stringifyJson(parseTaskInputSummary(job.input), '任务输入摘要'),
    },
    payloads,
  };
}

export function decodeRecord(
  collection: string,
  json: string,
  payloads: readonly Pick<EncodedRecordPayload, 'kind' | 'key' | 'json'>[] = [],
  hydrateKinds: readonly RecordPayloadKind[] = ['checkpoint', 'output', 'history'],
): JsonValue {
  const decodedValue = parseJsonValue(json, '记录');
  if (collection !== 'jobs') return decodedValue;
  const decoded = requireJsonObject(decodedValue, '任务记录');
  const hydrated = new Set(hydrateKinds);
  if (hydrated.has('checkpoint')) {
    const checkpoints =
      decoded.checkpoints === undefined
        ? {}
        : requireJsonObject(decoded.checkpoints, '任务 checkpoints');
    for (const payload of payloads) {
      if (payload.kind === 'checkpoint')
        Object.defineProperty(checkpoints, payload.key, {
          value: parseJsonValue(payload.json, '任务检查点'),
          enumerable: true,
          configurable: true,
          writable: true,
        });
    }
    decoded.checkpoints = checkpoints;
  } else {
    delete decoded.checkpoints;
  }

  if (hydrated.has('output')) {
    const payload = payloads.find((item) => item.kind === 'output' && item.key === '');
    if (payload) decoded.output = parseJsonValue(payload.json, '任务输出');
  } else {
    delete decoded.output;
  }

  if (hydrated.has('history')) {
    const payload = payloads.find((item) => item.kind === 'history' && item.key === '');
    if (payload) decoded.history = parseJsonValue(payload.json, '任务历史');
    else if (decoded.history === undefined) decoded.history = [];
  } else {
    delete decoded.history;
  }
  return decoded;
}

export function decodeRecordMetadata(
  json: string,
  index: RecordIndex,
  payloadMetadataRows: readonly RecordPayloadMetadataRow[],
  checkpointKeys?: readonly string[],
): RecordMetadata {
  const record = requireJsonObject(parseJsonValue(json, '记录元数据'), '记录元数据');
  applyIndex(record, 'createdAt', index.createdAt);
  applyIndex(record, 'updatedAt', index.updatedAt);
  applyIndex(record, 'status', index.status);
  applyIndex(record, 'nextRunAt', index.nextRunAt);
  applyIndex(record, 'leaseUntil', index.leaseUntil);
  const inputSummary = decodeInputSummary(index.inputSummaryJson);
  const payloads = payloadMetadataRows
    .filter(
      (payload) =>
        checkpointKeys === undefined ||
        payload.kind !== 'checkpoint' ||
        checkpointKeys.includes(payload.key),
    )
    .sort((a, b) => a.position - b.position)
    .map(decodePayloadMetadata);
  const history = payloads.find((payload) => payload.kind === 'history');
  const count = history?.summary.arrayLengths?.items ?? 0;
  const historyCount = requireNonnegativeInteger(count, '任务历史计数');
  return { record, inputSummary, historyCount, payloads };
}

function indexFromRecord(record: Record<string, unknown> | undefined): RecordIndex {
  return {
    createdAt: nullableString(record?.createdAt),
    updatedAt: nullableString(record?.updatedAt),
    status: nullableString(record?.status),
    nextRunAt: nullableString(record?.nextRunAt),
    leaseUntil: nullableString(record?.leaseUntil),
    inputSummaryJson: null,
  };
}

function decodeInputSummary(json: string | null): TaskInputSummary {
  if (json === null) return {};
  return parseTaskInputSummary(parseJsonValue(json, '任务输入摘要'));
}

function decodePayloadMetadata(row: RecordPayloadMetadataRow): RecordPayloadMetadata {
  if (row.kind !== 'checkpoint' && row.kind !== 'output' && row.kind !== 'history')
    throw new Error('任务载荷类型无效');
  if (typeof row.key !== 'string') throw new Error('任务载荷 key 无效');
  const byteLength = requireNonnegativeInteger(row.byteLength, '任务载荷长度');
  const summary = decodePayloadSummary(row.summaryJson, row.kind, row.key, byteLength);
  return { kind: row.kind, key: row.key, byteLength, summary };
}

function encodePayload(
  collection: string,
  recordId: string,
  kind: RecordPayloadKind,
  key: string,
  value: unknown,
  position: number,
): EncodedRecordPayload {
  const json = stringifyJson(value, `任务 ${kind}`);
  return {
    collection,
    recordId,
    kind,
    key,
    json,
    byteLength: Buffer.byteLength(json),
    summaryJson: stringifyJson(summarizePayload(kind, key, value), '任务载荷摘要'),
    position,
  };
}

interface EncodableJob extends JsonRecord {
  id: string;
  type: string;
  status: TaskStatus;
  input: JsonRecord;
  attempts: number;
  inputVersion: number;
  runAttempt: number;
  checkpoints: JsonRecord;
  history: unknown[];
  events: unknown[];
}

function validateNewJobRecord(job: JsonRecord, storageId: string): EncodableJob {
  const id = requireNonemptyString(job.id, '任务 ID');
  if (id !== storageId) throw new Error('任务 ID 与主键不一致');
  const type = requireNonemptyString(job.type, '任务类型');
  const status = decodeTaskStatus(job.status);
  const stage = requireNonemptyString(job.stage, '任务 stage');
  const createdAt = requireNonemptyString(job.createdAt, '任务 createdAt');
  const updatedAt = requireNonemptyString(job.updatedAt, '任务 updatedAt');
  const input = requireRecord(job.input, '任务 input');
  const attempts = requireNonnegativeInteger(job.attempts, '任务 attempts');
  if (
    !Number.isSafeInteger(job.inputVersion) ||
    typeof job.inputVersion !== 'number' ||
    job.inputVersion < 1
  )
    throw new Error('任务 inputVersion 无效');
  const runAttempt = requireNonnegativeInteger(job.runAttempt, '任务 runAttempt');
  const checkpoints = requireRecord(job.checkpoints, '任务 checkpoints');
  if (!Array.isArray(job.history)) throw new Error('任务 history 必须是数组');
  if (!Array.isArray(job.events)) throw new Error('任务 events 必须是数组');

  return {
    ...job,
    id,
    type,
    status,
    stage,
    createdAt,
    updatedAt,
    input,
    attempts,
    inputVersion: job.inputVersion,
    runAttempt,
    checkpoints,
    history: job.history,
    events: job.events,
  };
}

function decodeTaskStatus(value: unknown): TaskStatus {
  switch (value) {
    case 'draft':
    case 'queued':
    case 'running':
    case 'succeeded':
    case 'failed':
    case 'needs_review':
    case 'cancelled':
      return value;
    default:
      throw new Error('任务状态无效');
  }
}

function requireNonemptyString(value: unknown, label: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  throw new Error(`${label}无效`);
}

function applyIndex(
  record: Record<string, unknown>,
  key: keyof RecordIndex,
  value: string | null,
): void {
  if (key === 'inputSummaryJson' || value === null) return;
  record[key] = value;
}
