import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import type { TaskRecord } from '@listening/contracts';
import { RecordRepository, StoredRecordDecodeError } from './record-repository.js';
import type { RecordDecodeContext, RecordDecoder, RecordDecoderRegistry } from './record-types.js';
import { createCurrentSchema } from './schema.js';
import { requireJsonObject } from './record-json.js';

let db: DatabaseSync | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function repository(recordDecoders: RecordDecoderRegistry = {}) {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  createCurrentSchema(db);
  return new RecordRepository(
    db,
    (sql) => db!.prepare(sql),
    (operation) => operation(),
    recordDecoders,
  );
}

function task(): TaskRecord {
  return {
    id: 'task-one',
    type: 'fixture',
    status: 'queued',
    stage: '等待处理',
    input: {},
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:00:00.000Z',
    attempts: 0,
    runAttempt: 0,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [{ type: 'created', at: '2026-10-30T00:00:00.000Z' }],
  };
}

function mediaDecoder(value: unknown, context: RecordDecodeContext) {
  const record = requireJsonObject(value, `${context.collection}/${context.id}`);
  if (typeof record.id !== 'string' || typeof record.filename !== 'string')
    throw new Error('媒体 id 或 filename 无效');
  return { id: record.id, filename: record.filename };
}

it('returns raw JSON as unknown and validates registered collections on raw reads', () => {
  const store = repository({ media: mediaDecoder });
  const media = { id: 'media-one', filename: 'one.wav', size: 12 };
  store.put('media', media.id, media);

  expect(store.get('media', media.id)).toEqual(media);
  expect(store.get('media', media.id, mediaDecoder)).toEqual({
    id: media.id,
    filename: media.filename,
  });
  store.put('media', 'invalid-media', { id: 'invalid-media', size: 12 });
  expect(() => store.get('media', 'invalid-media')).toThrow(
    '记录 media/invalid-media record格式无效：媒体 id 或 filename 无效',
  );

  store.put('featureFlags', 'local', false);
  expect(store.get('featureFlags', 'local')).toBe(false);
  expect(
    store.get('featureFlags', 'local', (value) => {
      if (typeof value !== 'boolean') throw new Error('feature flag must be boolean');
      return value;
    }),
  ).toBe(false);
});

it('wraps decoder failures with storage context and preserves the original cause', () => {
  const store = repository();
  const media = { id: 'invalid-media', filename: 7 };
  store.put('media', media.id, media);
  const cause = new Error('filename must be a string');
  let caught: unknown;

  try {
    store.get('media', media.id, () => {
      throw cause;
    });
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(StoredRecordDecodeError);
  if (!(caught instanceof StoredRecordDecodeError))
    throw new Error('decoder error was not wrapped');
  expect(caught.message).toContain('记录 media/invalid-media record格式无效');
  expect(caught.cause).toBe(cause);
});

it('returns task payloads as unknown unless the caller supplies a decoder', () => {
  const store = repository();
  const job = task();
  store.put('jobs', job.id, job);
  store.putPayload('jobs', job.id, {
    kind: 'checkpoint',
    key: 'translationText',
    value: { text: '已缓存译文' },
  });

  expect(store.getCheckpoint('jobs', job.id, 'translationText')).toEqual({ text: '已缓存译文' });
  const decodeText: RecordDecoder<{ text: string }> = (value) => {
    const record = requireJsonObject(value, '译文检查点');
    if (typeof record.text !== 'string') throw new Error('译文检查点 text 无效');
    return { text: record.text };
  };
  expect(store.getCheckpoint('jobs', job.id, 'translationText', decodeText)).toEqual({
    text: '已缓存译文',
  });
  expect(store.getPayload('jobs', job.id, { kind: 'checkpoint', key: 'translationText' })).toEqual({
    text: '已缓存译文',
  });
});
