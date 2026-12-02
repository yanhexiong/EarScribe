import { batches } from './batches.js';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { TaskPayloadSummary } from '@listening/contracts';
import { decodeRecord, decodeRecordMetadata, encodeRecord } from './record-codec.js';
import { decodePayloadSummary } from './task-payload-summary.js';
import type {
  EncodedRecord,
  EncodedRecordPayload,
  RecordDecodeContext,
  RecordDecoder,
  RecordDecoderRegistry,
  RecordIndex,
  RecordMetadata,
  RecordPayloadKind,
  RecordPayloadMetadataRow,
  RecordWriteValidatorRegistry,
} from './record-types.js';
import { isJsonRecord, parseJsonValue, type JsonValue } from './record-json.js';

type Prepare = (sql: string) => StatementSync;
type Atomic = <Result>(operation: () => Result) => Result;

export class StoredRecordDecodeError extends Error {
  constructor(collection: string, id: string, path: string, detail: string, cause: unknown) {
    const prefix = `${collection}/${id} `;
    const message = detail.startsWith(prefix) ? detail.slice(prefix.length) : detail;
    super(`记录 ${collection}/${id} ${path}格式无效：${message}`, { cause });
    this.name = 'StoredRecordDecodeError';
  }
}

export interface RecordPayloadWrite {
  kind: RecordPayloadKind;
  key: string;
  value: unknown;
}

export interface RecordMetadataOptions {
  checkpointKeys?: readonly string[];
  order?: 'created_asc' | 'created_desc';
}

export interface RecordCandidateOptions {
  statuses: readonly string[];
  eligibleAt: string;
  leaseExpiredAt?: string;
  limit: number;
  checkpointKeys?: readonly string[];
}

interface DatabaseRecord {
  collection: string;
  id: string;
  json: string;
  created_at: string | null;
  updated_at: string | null;
  status: string | null;
  next_run_at: string | null;
  lease_until: string | null;
  input_summary_json: string | null;
}

interface DatabasePayload extends RecordPayloadMetadataRow {}

export class RecordRepository {
  constructor(
    private readonly db: DatabaseSync,
    prepareStatement: Prepare,
    private readonly atomic: Atomic,
    private readonly recordDecoders: RecordDecoderRegistry = {},
    private readonly recordWriteValidators: RecordWriteValidatorRegistry = {},
  ) {
    this._prepare = prepareStatement;
  }

  get(collection: string, id: string): JsonValue | undefined;
  get<T>(collection: string, id: string, decoder: RecordDecoder<T>): T | undefined;
  get(collection: string, id: string, decoder?: RecordDecoder<unknown>): unknown {
    const row = this.recordRow(
      this.prepare('SELECT * FROM records WHERE collection=? AND id=?').get(collection, id),
    );
    if (!row) return undefined;
    return this.decodeCollectionRecord(
      collection,
      id,
      decodeRecord(collection, row.json, this.payloadRows(collection, id)),
      decoder,
    );
  }

  getWithoutCheckpoints(collection: string, id: string): JsonValue | undefined;
  getWithoutCheckpoints<T>(
    collection: string,
    id: string,
    decoder: RecordDecoder<T>,
  ): T | undefined;
  getWithoutCheckpoints(collection: string, id: string, decoder?: RecordDecoder<unknown>): unknown {
    const row = this.recordRow(
      this.prepare('SELECT * FROM records WHERE collection=? AND id=?').get(collection, id),
    );
    if (!row) return undefined;
    return this.decodeCollectionRecord(
      collection,
      id,
      decodeRecord(collection, row.json, this.payloadRows(collection, id, 'history'), ['history']),
      decoder,
    );
  }

  getCheckpoint(collection: string, id: string, key: string): JsonValue | undefined;
  getCheckpoint<T>(
    collection: string,
    id: string,
    key: string,
    decoder: RecordDecoder<T>,
  ): T | undefined;
  getCheckpoint(
    collection: string,
    id: string,
    key: string,
    decoder?: RecordDecoder<unknown>,
  ): unknown {
    const row = this.prepare(
      "SELECT json FROM record_payloads WHERE collection=? AND record_id=? AND kind='checkpoint' AND payload_key=?",
    ).get(collection, id, key);
    const json = readJsonColumn(row, '任务检查点');
    if (json === undefined) return undefined;
    return this.decodeProvidedValue(
      collection,
      id,
      `checkpoints.${key}`,
      parseJsonValue(json, '任务检查点'),
      decoder,
    );
  }

  getOutput(collection: string, id: string): JsonValue | undefined;
  getOutput<T>(collection: string, id: string, decoder: RecordDecoder<T>): T | undefined;
  getOutput(collection: string, id: string, decoder?: RecordDecoder<unknown>): unknown {
    const row = this.prepare(
      "SELECT json FROM record_payloads WHERE collection=? AND record_id=? AND kind='output' AND payload_key=''",
    ).get(collection, id);
    const json = readJsonColumn(row, '任务输出');
    if (json === undefined) return undefined;
    return this.decodeProvidedValue(
      collection,
      id,
      'output',
      parseJsonValue(json, '任务输出'),
      decoder,
    );
  }

  getOutputSummary(collection: string, id: string): TaskPayloadSummary | undefined {
    const row = this.prepare(
      "SELECT summary_json,byte_length FROM record_payloads WHERE collection=? AND record_id=? AND kind='output' AND payload_key=''",
    ).get(collection, id);
    if (row === undefined) return undefined;
    if (
      !isJsonRecord(row) ||
      typeof row.summary_json !== 'string' ||
      typeof row.byte_length !== 'number'
    )
      throw new Error('数据库任务输出摘要行格式无效');
    return decodePayloadSummary(row.summary_json, 'output', '', row.byte_length);
  }

  getPayload(
    collection: string,
    id: string,
    payload: Pick<RecordPayloadWrite, 'kind' | 'key'>,
  ): JsonValue | undefined;
  getPayload<T>(
    collection: string,
    id: string,
    payload: Pick<RecordPayloadWrite, 'kind' | 'key'>,
    decoder: RecordDecoder<T>,
  ): T | undefined;
  getPayload(
    collection: string,
    id: string,
    payload: Pick<RecordPayloadWrite, 'kind' | 'key'>,
    decoder?: RecordDecoder<unknown>,
  ): unknown {
    if (payload.kind === 'output' && payload.key === '') {
      return decoder ? this.getOutput(collection, id, decoder) : this.getOutput(collection, id);
    }
    if (payload.kind === 'checkpoint') {
      return decoder
        ? this.getCheckpoint(collection, id, payload.key, decoder)
        : this.getCheckpoint(collection, id, payload.key);
    }
    const row = this.prepare(
      'SELECT json FROM record_payloads WHERE collection=? AND record_id=? AND kind=? AND payload_key=?',
    ).get(collection, id, payload.kind, payload.key);
    const json = readJsonColumn(row, '任务记录载荷');
    if (json === undefined) return undefined;
    return this.decodeProvidedValue(
      collection,
      id,
      `payload.${payload.kind}.${payload.key}`,
      parseJsonValue(json, '任务记录载荷'),
      decoder,
    );
  }

  list(collection: string): JsonValue[];
  list<T>(collection: string, decoder: RecordDecoder<T>): T[];
  list(collection: string, decoder?: RecordDecoder<unknown>): unknown[] {
    const rows = this.prepare('SELECT * FROM records WHERE collection=? ORDER BY rowid').all(
      collection,
    );
    return rows.map((value) => {
      const row = this.requireRecordRow(value);
      return this.decodeCollectionRecord(
        collection,
        row.id,
        decodeRecord(collection, row.json, this.payloadRows(collection, row.id)),
        decoder,
      );
    });
  }

  listWithCheckpoints(collection: string, keys: readonly string[]): JsonValue[];
  listWithCheckpoints<T>(
    collection: string,
    keys: readonly string[],
    decoder: RecordDecoder<T>,
  ): T[];
  listWithCheckpoints(
    collection: string,
    keys: readonly string[],
    decoder?: RecordDecoder<unknown>,
  ): unknown[] {
    const rows = this.prepare('SELECT * FROM records WHERE collection=? ORDER BY rowid').all(
      collection,
    );
    return rows.map((value) => {
      const row = this.requireRecordRow(value);
      return this.decodeCollectionRecord(
        collection,
        row.id,
        decodeRecord(collection, row.json, this.selectedPayloadRows(collection, row.id, keys)),
        decoder,
      );
    });
  }

  getWithCheckpoints(
    collection: string,
    id: string,
    keys: readonly string[],
  ): JsonValue | undefined;
  getWithCheckpoints<T>(
    collection: string,
    id: string,
    keys: readonly string[],
    decoder: RecordDecoder<T>,
  ): T | undefined;
  getWithCheckpoints(
    collection: string,
    id: string,
    keys: readonly string[],
    decoder?: RecordDecoder<unknown>,
  ): unknown {
    const row = this.recordRow(
      this.prepare('SELECT * FROM records WHERE collection=? AND id=?').get(collection, id),
    );
    if (!row) return undefined;
    return this.decodeCollectionRecord(
      collection,
      id,
      decodeRecord(collection, row.json, this.selectedPayloadRows(collection, id, keys)),
      decoder,
    );
  }

  getRecordMetadata(
    collection: string,
    id: string,
    options: RecordMetadataOptions = {},
  ): RecordMetadata | undefined {
    const row = this.recordRow(
      this.prepare(
        "SELECT collection,id,CASE WHEN collection='jobs' THEN json_remove(json,'$.input') ELSE json END AS json,created_at,updated_at,status,next_run_at,lease_until,input_summary_json FROM records WHERE collection=? AND id=?",
      ).get(collection, id),
    );
    if (!row) return undefined;
    return this.decodeMetadataRows(
      [row],
      this.metadataPayloadRows(collection, [id], options.checkpointKeys),
    ).get(id);
  }

  listRecordMetadata(collection: string, options: RecordMetadataOptions = {}): RecordMetadata[] {
    const order = options.order === 'created_asc' ? 'ASC' : 'DESC';
    const rows = this.prepare(
      `SELECT collection,id,CASE WHEN collection='jobs' THEN json_remove(json,'$.input') ELSE json END AS json,created_at,updated_at,status,next_run_at,lease_until,input_summary_json FROM records WHERE collection=? ORDER BY created_at ${order},id ${order}`,
    ).all(collection);
    const parsed = rows.map((row) => this.requireRecordRow(row));
    const payloadRows = this.metadataPayloadRows(
      collection,
      parsed.map((row) => row.id),
      options.checkpointKeys,
    );
    const decoded = this.decodeMetadataRows(parsed, payloadRows);
    return parsed.map((row) => {
      const value = decoded.get(row.id);
      if (!value) throw new Error('数据库任务摘要查询结果不完整');
      return value;
    });
  }

  listRecordCandidates(collection: string, options: RecordCandidateOptions): RecordMetadata[] {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 10_000)
      throw new Error('任务候选上限必须在 1 到 10000 之间');
    const conditions: string[] = [];
    const params: Array<string | number> = [collection];
    const otherStatuses = options.statuses.filter(
      (status) => status !== 'queued' && status !== 'running',
    );
    const eligible: string[] = [];
    if (options.statuses.includes('queued')) {
      eligible.push("(status='queued' AND (next_run_at IS NULL OR next_run_at<=?))");
      params.push(options.eligibleAt);
    }
    if (options.statuses.includes('running') && options.leaseExpiredAt) {
      eligible.push("(status='running' AND (lease_until IS NULL OR lease_until<=?))");
      params.push(options.leaseExpiredAt);
    }
    if (otherStatuses.length) {
      eligible.push(`status IN (${otherStatuses.map(() => '?').join(',')})`);
      params.push(...otherStatuses);
    }
    if (!eligible.length) return [];
    conditions.push(`(${eligible.join(' OR ')})`);
    params.push(options.limit);
    const rows = this.prepare(
      `SELECT collection,id,CASE WHEN collection='jobs' THEN json_remove(json,'$.input') ELSE json END AS json,created_at,updated_at,status,next_run_at,lease_until,input_summary_json FROM records WHERE collection=? AND ${conditions.join(' AND ')} ORDER BY created_at ASC,id ASC LIMIT ?`,
    ).all(...params);
    const parsed = rows.map((row) => this.requireRecordRow(row));
    const payloadRows = this.metadataPayloadRows(
      collection,
      parsed.map((row) => row.id),
      options.checkpointKeys,
    );
    const decoded = this.decodeMetadataRows(parsed, payloadRows);
    return parsed.map((row) => {
      const value = decoded.get(row.id);
      if (!value) throw new Error('数据库任务候选查询结果不完整');
      return value;
    });
  }

  put<T>(collection: string, id: string, value: T): T {
    const encoded = encodeRecord(collection, id, value);
    this.atomic(() => {
      this.validateWrite(collection, id, value);
      this.writeRecord(collection, id, encoded);
      this.prepare('DELETE FROM record_payloads WHERE collection=? AND record_id=?').run(
        collection,
        id,
      );
      this.writePayloads(encoded.payloads);
    });
    return value;
  }

  putPreservingPayloads<T>(collection: string, id: string, value: T): T {
    const encoded = encodeRecord(collection, id, recordForMetadataEncoding(collection, value));
    this.atomic(() => {
      this.validateWrite(collection, id, value);
      this.upsertRecord(collection, id, encoded.json, encoded.index);
    });
    return value;
  }

  putRecordAndPayloads<T>(
    collection: string,
    id: string,
    value: T,
    payloads: readonly RecordPayloadWrite[],
  ): T {
    const encoded = encodeRecord(collection, id, recordForMetadataEncoding(collection, value));
    this.atomic(() => {
      this.validateWrite(collection, id, value);
      this.upsertRecord(collection, id, encoded.json, encoded.index);
      for (const payload of payloads) this.writePayload(collection, id, payload);
    });
    return value;
  }

  putPreservingCheckpoints<T>(collection: string, id: string, value: T): void {
    this.putPreservingPayloads(collection, id, value);
  }

  /** Restores old records as a batch so repair can run before the write guard. */
  restoreMany(records: readonly { collection: string; id: string; value: unknown }[]): void {
    this.atomic(() => {
      for (const record of records) {
        const encoded = encodeRecord(record.collection, record.id, record.value);
        this.writeRecord(record.collection, record.id, encoded);
        this.prepare('DELETE FROM record_payloads WHERE collection=? AND record_id=?').run(
          record.collection,
          record.id,
        );
        this.writePayloads(encoded.payloads);
      }
    });
  }

  validateStoredRecords(): void {
    for (const [collection, validator] of Object.entries(this.recordWriteValidators)) {
      const rows = this.prepare('SELECT id,json FROM records WHERE collection=?').all(collection);
      for (const value of rows) {
        if (!isJsonRecord(value) || typeof value.id !== 'string' || typeof value.json !== 'string')
          throw new Error(`数据库 ${collection} 记录校验行无效`);
        const parsed = parseJsonValue(value.json, `${collection}记录`);
        validator(this.db, collection, value.id, parsed);
      }
    }
  }

  putCheckpoint(collection: string, id: string, key: string, value: unknown): void {
    this.putPayload(collection, id, { kind: 'checkpoint', key, value });
  }

  putPayload(collection: string, id: string, payload: RecordPayloadWrite): void {
    this.atomic(() => this.writePayload(collection, id, payload));
  }

  remove(collection: string, id: string): void {
    this.prepare('DELETE FROM records WHERE collection=? AND id=?').run(collection, id);
  }

  private writeRecord(collection: string, id: string, encoded: EncodedRecord): void {
    this.upsertRecord(collection, id, encoded.json, encoded.index);
  }

  private upsertRecord(collection: string, id: string, json: string, index: RecordIndex): void {
    this.prepare(
      'INSERT INTO records(collection,id,json,created_at,updated_at,status,next_run_at,lease_until,input_summary_json) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET json=excluded.json,created_at=excluded.created_at,updated_at=excluded.updated_at,status=excluded.status,next_run_at=excluded.next_run_at,lease_until=excluded.lease_until,input_summary_json=excluded.input_summary_json',
    ).run(
      collection,
      id,
      json,
      index.createdAt,
      index.updatedAt,
      index.status,
      index.nextRunAt,
      index.leaseUntil,
      index.inputSummaryJson ?? '{}',
    );
  }

  private writePayloads(payloads: readonly EncodedRecordPayload[]): void {
    for (const payload of payloads) {
      this.prepare(
        'INSERT INTO record_payloads(collection,record_id,kind,payload_key,json,byte_length,summary_json,position) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        payload.collection,
        payload.recordId,
        payload.kind,
        payload.key,
        payload.json,
        payload.byteLength,
        payload.summaryJson,
        payload.position,
      );
    }
  }

  private writePayload(collection: string, id: string, payload: RecordPayloadWrite): void {
    if (collection !== 'jobs') throw new Error('分离载荷只允许用于任务记录');
    if (payload.value === undefined) {
      this.prepare(
        'DELETE FROM record_payloads WHERE collection=? AND record_id=? AND kind=? AND payload_key=?',
      ).run(collection, id, payload.kind, payload.key);
      return;
    }
    const encoded = encodeRecord(collection, id, payloadRecordForEncoding(collection, id, payload));
    const match = encoded.payloads.find(
      (entry) => entry.kind === payload.kind && entry.key === payload.key,
    );
    if (!match) throw new Error('载荷编码结果与请求类型不匹配');
    this.prepare(
      'INSERT INTO record_payloads(collection,record_id,kind,payload_key,json,byte_length,summary_json,position) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(collection,record_id,kind,payload_key) DO UPDATE SET json=excluded.json,byte_length=excluded.byte_length,summary_json=excluded.summary_json,position=excluded.position',
    ).run(
      match.collection,
      match.recordId,
      match.kind,
      match.key,
      match.json,
      match.byteLength,
      match.summaryJson,
      match.position,
    );
  }

  private metadataPayloadRows(
    collection: string,
    ids: readonly string[],
    checkpointKeys?: readonly string[],
  ): DatabasePayload[] {
    const result: DatabasePayload[] = [];
    for (const batch of batches([...new Set(ids)], 400)) {
      if (!batch.length) continue;
      const idList = batch.map(() => '?').join(',');
      let payloadFilter = "kind IN ('output','history')";
      const params: Array<string> = [collection, ...batch];
      if (checkpointKeys?.length) {
        payloadFilter += ` OR (kind='checkpoint' AND payload_key IN (${checkpointKeys.map(() => '?').join(',')}))`;
        params.push(...checkpointKeys);
      }
      const rows = this.prepare(
        `SELECT collection,record_id,kind,payload_key AS key,byte_length AS byteLength,summary_json AS summaryJson,position FROM record_payloads WHERE collection=? AND record_id IN (${idList}) AND (${payloadFilter}) ORDER BY position`,
      ).all(...params);
      for (const row of rows) {
        result.push(parsePayloadMetadataRow(row));
      }
    }
    return result;
  }

  private decodeMetadataRows(
    rows: readonly DatabaseRecord[],
    payloadRows: readonly DatabasePayload[],
  ): Map<string, RecordMetadata> {
    const payloadsById = new Map<string, DatabasePayload[]>();
    for (const payload of payloadRows) {
      const values = payloadsById.get(payload.recordId) ?? [];
      values.push(payload);
      payloadsById.set(payload.recordId, values);
    }
    const result = new Map<string, RecordMetadata>();
    for (const row of rows) {
      const payloads = payloadsById.get(row.id) ?? [];
      result.set(row.id, decodeRecordMetadata(row.json, recordIndex(row), payloads));
    }
    return result;
  }

  private decodeCollectionRecord(
    collection: string,
    id: string,
    value: JsonValue,
    decoder?: RecordDecoder<unknown>,
  ): unknown {
    return this.decodeValue(collection, id, 'record', value, decoder);
  }

  private validateWrite(collection: string, id: string, value: unknown): void {
    this.recordWriteValidators[collection]?.(this.db, collection, id, value);
  }

  private decodeValue(
    collection: string,
    id: string,
    path: string,
    value: JsonValue,
    decoder?: RecordDecoder<unknown>,
  ): unknown {
    if (decoder) return this.runDecoder(collection, id, path, value, decoder);
    const validator = this.recordDecoders[collection];
    if (validator) this.runDecoder(collection, id, path, value, validator);
    return value;
  }

  private decodeProvidedValue(
    collection: string,
    id: string,
    path: string,
    value: JsonValue,
    decoder?: RecordDecoder<unknown>,
  ): unknown {
    return this.runDecoder(collection, id, path, value, decoder);
  }

  private runDecoder(
    collection: string,
    id: string,
    path: string,
    value: JsonValue,
    selected?: RecordDecoder<unknown>,
  ): unknown {
    if (!selected) return value;
    const context: RecordDecodeContext = { collection, id, path };
    try {
      return selected(value, context);
    } catch (error) {
      const detail = error instanceof Error ? error.message : '记录字段无效';
      throw new StoredRecordDecodeError(collection, id, path, detail, error);
    }
  }

  private payloadRows(
    collection: string,
    id: string,
    kind?: RecordPayloadKind,
  ): Array<Pick<EncodedRecordPayload, 'kind' | 'key' | 'json'>> {
    const kindFilter = kind ? ' AND kind=?' : '';
    const rows = this.prepare(
      `SELECT kind,payload_key AS key,json FROM record_payloads WHERE collection=? AND record_id=?${kindFilter} ORDER BY kind,position`,
    ).all(collection, id, ...(kind ? [kind] : []));
    return rows.map(parseRecordPayloadRow);
  }

  private selectedPayloadRows(
    collection: string,
    id: string,
    checkpointKeys: readonly string[],
  ): Array<Pick<EncodedRecordPayload, 'kind' | 'key' | 'json'>> {
    const keys = [...new Set(checkpointKeys)];
    const checkpointFilter = keys.length
      ? ` OR (kind='checkpoint' AND payload_key IN (${keys.map(() => '?').join(',')}))`
      : '';
    const rows = this.prepare(
      `SELECT kind,payload_key AS key,json FROM record_payloads WHERE collection=? AND record_id=? AND (kind IN ('output','history')${checkpointFilter}) ORDER BY kind,position`,
    ).all(collection, id, ...keys);
    return rows.map(parseRecordPayloadRow);
  }

  private requireRecordRow(value: unknown): DatabaseRecord {
    const row = this.recordRow(value);
    if (!row) throw new Error('数据库记录列表包含空行');
    return row;
  }

  private recordRow(value: unknown): DatabaseRecord | undefined {
    if (value === undefined) return undefined;
    if (!isJsonRecord(value)) throw new Error('数据库记录行格式无效');
    if (
      typeof value.collection !== 'string' ||
      typeof value.id !== 'string' ||
      typeof value.json !== 'string'
    )
      throw new Error('数据库记录主键或 JSON 无效');
    return {
      collection: value.collection,
      id: value.id,
      json: value.json,
      created_at: requireNullableString(value.created_at, 'created_at'),
      updated_at: requireNullableString(value.updated_at, 'updated_at'),
      status: requireNullableString(value.status, 'status'),
      next_run_at: requireNullableString(value.next_run_at, 'next_run_at'),
      lease_until: requireNullableString(value.lease_until, 'lease_until'),
      input_summary_json: requireString(value.input_summary_json, 'input_summary_json'),
    };
  }

  private prepare(sql: string): StatementSync {
    return this._prepare(sql);
  }

  private readonly _prepare: Prepare;
}

function recordIndex(row: DatabaseRecord): RecordIndex {
  return {
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status,
    nextRunAt: row.next_run_at,
    leaseUntil: row.lease_until,
    inputSummaryJson: row.input_summary_json,
  };
}

function recordForMetadataEncoding(collection: string, value: unknown): unknown {
  if (collection !== 'jobs' || !isJsonRecord(value)) return value;
  const record = { ...value };
  record.checkpoints = {};
  record.history = [];
  delete record.output;
  return record;
}

function payloadRecordForEncoding(
  collection: string,
  id: string,
  payload: RecordPayloadWrite,
): unknown {
  return {
    id,
    type: 'storage-payload',
    status: 'queued',
    stage: 'storage-payload',
    input: {},
    attempts: 0,
    inputVersion: 1,
    runAttempt: 0,
    checkpoints: payload.kind === 'checkpoint' ? { [payload.key]: payload.value } : {},
    history: payload.kind === 'history' ? payload.value : [],
    events: [],
    createdAt: '1970-01-01T00:00:00.000Z',
    updatedAt: '1970-01-01T00:00:00.000Z',
    ...(payload.kind === 'output' ? { output: payload.value } : {}),
  };
}

function parsePayloadMetadataRow(value: unknown): DatabasePayload {
  if (!isJsonRecord(value)) throw new Error('数据库任务载荷摘要行格式无效');
  if (
    typeof value.collection !== 'string' ||
    typeof value.record_id !== 'string' ||
    typeof value.kind !== 'string' ||
    typeof value.key !== 'string' ||
    typeof value.byteLength !== 'number' ||
    !Number.isSafeInteger(value.byteLength) ||
    value.byteLength < 0 ||
    typeof value.summaryJson !== 'string' ||
    typeof value.position !== 'number' ||
    !Number.isSafeInteger(value.position) ||
    value.position < 0
  )
    throw new Error('数据库任务载荷摘要行格式无效');
  return {
    collection: value.collection,
    recordId: value.record_id,
    kind: value.kind,
    key: value.key,
    byteLength: value.byteLength,
    summaryJson: value.summaryJson,
    position: value.position,
  };
}

function parseRecordPayloadRow(
  value: unknown,
): Pick<EncodedRecordPayload, 'kind' | 'key' | 'json'> {
  if (
    !isJsonRecord(value) ||
    (value.kind !== 'checkpoint' && value.kind !== 'output' && value.kind !== 'history') ||
    typeof value.key !== 'string' ||
    typeof value.json !== 'string'
  )
    throw new Error('数据库任务载荷行格式无效');
  return { kind: value.kind, key: value.key, json: value.json };
}

function requireString(value: unknown, name: string): string {
  if (typeof value === 'string') return value;
  throw new Error(`数据库记录列 ${name} 无效`);
}

function requireNullableString(value: unknown, name: string): string | null {
  if (value === null) return null;
  return requireString(value, name);
}

function readJsonColumn(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (!isJsonRecord(value) || typeof value.json !== 'string')
    throw new Error(`数据库${label}行格式无效`);
  return value.json;
}
