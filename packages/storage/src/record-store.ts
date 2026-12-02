import type { TaskPayloadSummary } from '@listening/contracts';
import type { RecordDecoder, RecordMetadata } from './record-types.js';
import type {
  RecordRepository,
  RecordMetadataOptions,
  RecordCandidateOptions,
  RecordPayloadWrite,
} from './record-repository.js';

/** Typed record access shares the store's read snapshot; state aggregates live in SqliteStore. */
export abstract class RecordStore {
  protected abstract readonly records: RecordRepository;
  protected abstract readTransaction<Result>(operation: () => Result): Result;

  get(collection: string, id: string): unknown;
  get<Value>(collection: string, id: string, decoder: RecordDecoder<Value>): Value | undefined;
  get<Value>(collection: string, id: string, decoder?: RecordDecoder<Value>): unknown {
    return this.readTransaction(() =>
      decoder ? this.records.get(collection, id, decoder) : this.records.get(collection, id),
    );
  }

  list(collection: string): unknown[];
  list<Value>(collection: string, decoder: RecordDecoder<Value>): Value[];
  list<Value>(collection: string, decoder?: RecordDecoder<Value>): unknown {
    return this.readTransaction(() =>
      decoder ? this.records.list(collection, decoder) : this.records.list(collection),
    );
  }

  getWithoutCheckpoints(collection: string, id: string): unknown;
  getWithoutCheckpoints<Value>(
    collection: string,
    id: string,
    decoder: RecordDecoder<Value>,
  ): Value | undefined;
  getWithoutCheckpoints<Value>(
    collection: string,
    id: string,
    decoder?: RecordDecoder<Value>,
  ): unknown {
    return this.readTransaction(() =>
      decoder
        ? this.records.getWithoutCheckpoints(collection, id, decoder)
        : this.records.getWithoutCheckpoints(collection, id),
    );
  }

  getCheckpoint(collection: string, id: string, key: string): unknown;
  getCheckpoint<Value>(
    collection: string,
    id: string,
    key: string,
    decoder: RecordDecoder<Value>,
  ): Value | undefined;
  getCheckpoint<Value>(
    collection: string,
    id: string,
    key: string,
    decoder?: RecordDecoder<Value>,
  ): unknown {
    return this.readTransaction(() =>
      decoder
        ? this.records.getCheckpoint(collection, id, key, decoder)
        : this.records.getCheckpoint(collection, id, key),
    );
  }

  getOutput(collection: string, id: string): unknown;
  getOutput<Value>(
    collection: string,
    id: string,
    decoder: RecordDecoder<Value>,
  ): Value | undefined;
  getOutput<Value>(collection: string, id: string, decoder?: RecordDecoder<Value>): unknown {
    return this.readTransaction(() =>
      decoder
        ? this.records.getOutput(collection, id, decoder)
        : this.records.getOutput(collection, id),
    );
  }

  getPayload(
    collection: string,
    id: string,
    payload: Pick<RecordPayloadWrite, 'kind' | 'key'>,
  ): unknown;
  getPayload<Value>(
    collection: string,
    id: string,
    payload: Pick<RecordPayloadWrite, 'kind' | 'key'>,
    decoder: RecordDecoder<Value>,
  ): Value | undefined;
  getPayload<Value>(
    collection: string,
    id: string,
    payload: Pick<RecordPayloadWrite, 'kind' | 'key'>,
    decoder?: RecordDecoder<Value>,
  ): unknown {
    return this.readTransaction(() =>
      decoder
        ? this.records.getPayload(collection, id, payload, decoder)
        : this.records.getPayload(collection, id, payload),
    );
  }

  listWithCheckpoints(collection: string, keys: readonly string[]): unknown[];
  listWithCheckpoints<Value>(
    collection: string,
    keys: readonly string[],
    decoder: RecordDecoder<Value>,
  ): Value[];
  listWithCheckpoints<Value>(
    collection: string,
    keys: readonly string[],
    decoder?: RecordDecoder<Value>,
  ): unknown {
    return this.readTransaction(() =>
      decoder
        ? this.records.listWithCheckpoints(collection, keys, decoder)
        : this.records.listWithCheckpoints(collection, keys),
    );
  }

  getWithCheckpoints(collection: string, id: string, keys: readonly string[]): unknown;
  getWithCheckpoints<Value>(
    collection: string,
    id: string,
    keys: readonly string[],
    decoder: RecordDecoder<Value>,
  ): Value | undefined;
  getWithCheckpoints<Value>(
    collection: string,
    id: string,
    keys: readonly string[],
    decoder?: RecordDecoder<Value>,
  ): unknown {
    return this.readTransaction(() =>
      decoder
        ? this.records.getWithCheckpoints(collection, id, keys, decoder)
        : this.records.getWithCheckpoints(collection, id, keys),
    );
  }

  put<Value>(collection: string, id: string, value: Value): Value {
    return this.records.put(collection, id, value);
  }
  remove(collection: string, id: string): void {
    this.records.remove(collection, id);
  }
  putCheckpoint(collection: string, id: string, key: string, value: unknown): void {
    this.records.putCheckpoint(collection, id, key, value);
  }
  getOutputSummary(collection: string, id: string): TaskPayloadSummary | undefined {
    return this.readTransaction(() => this.records.getOutputSummary(collection, id));
  }
  putPayload(collection: string, id: string, payload: RecordPayloadWrite): void {
    this.records.putPayload(collection, id, payload);
  }
  putPreservingCheckpoints<Value>(collection: string, id: string, value: Value): void {
    this.records.putPreservingCheckpoints(collection, id, value);
  }
  putPreservingPayloads<Value>(collection: string, id: string, value: Value): Value {
    return this.records.putPreservingPayloads(collection, id, value);
  }
  putRecordAndPayloads<Value>(
    collection: string,
    id: string,
    value: Value,
    payloads: readonly RecordPayloadWrite[],
  ): Value {
    return this.records.putRecordAndPayloads(collection, id, value, payloads);
  }
  getRecordMetadata(
    collection: string,
    id: string,
    options?: RecordMetadataOptions,
  ): RecordMetadata | undefined {
    return this.readTransaction(() => this.records.getRecordMetadata(collection, id, options));
  }
  listRecordMetadata(collection: string, options?: RecordMetadataOptions): RecordMetadata[] {
    return this.readTransaction(() => this.records.listRecordMetadata(collection, options));
  }
  listRecordCandidates(collection: string, options: RecordCandidateOptions): RecordMetadata[] {
    return this.readTransaction(() => this.records.listRecordCandidates(collection, options));
  }
}
