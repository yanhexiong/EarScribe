import type { TaskInputSummary, TaskPayloadSummary } from '@listening/contracts';
import type { DatabaseSync } from 'node:sqlite';
import type { JsonRecord } from './record-json.js';

export interface RecordDecodeContext {
  collection: string;
  id: string;
  path: string;
}

export type RecordDecoder<Value> = (value: unknown, context: RecordDecodeContext) => Value;

export type RecordDecoderRegistry = Readonly<Record<string, RecordDecoder<unknown>>>;

export type RecordWriteValidator = (
  db: DatabaseSync,
  collection: string,
  id: string,
  value: unknown,
) => void;

export type RecordWriteValidatorRegistry = Readonly<Record<string, RecordWriteValidator>>;

export interface RecordRepairPlan {
  changedCount: number;
  apply(): void;
}

export type RecordRepairPlanner = (db: DatabaseSync) => RecordRepairPlan | undefined;

export type RecordPayloadKind = 'checkpoint' | 'output' | 'history';

export interface EncodedRecordPayload {
  collection: string;
  recordId: string;
  kind: RecordPayloadKind;
  key: string;
  json: string;
  byteLength: number;
  summaryJson: string;
  position: number;
}

export interface RecordIndex {
  createdAt: string | null;
  updatedAt: string | null;
  status: string | null;
  nextRunAt: string | null;
  leaseUntil: string | null;
  inputSummaryJson: string | null;
}

export interface EncodedRecord {
  json: string;
  index: RecordIndex;
  payloads: EncodedRecordPayload[];
}

export interface RecordPayloadMetadata {
  kind: RecordPayloadKind;
  key: string;
  byteLength: number;
  summary: TaskPayloadSummary;
}

export interface RecordPayloadMetadataRow {
  collection: string;
  recordId: string;
  kind: string;
  key: string;
  byteLength: number;
  summaryJson: string;
  position: number;
}

export interface RecordMetadata {
  record: JsonRecord;
  inputSummary: TaskInputSummary;
  historyCount: number;
  payloads: RecordPayloadMetadata[];
}
