import { expect, it } from 'vitest';
import type { TaskRecord } from '@listening/contracts';
import { decodeRecord, decodeRecordMetadata, encodeRecord } from './record-codec.js';
import { normalizeLegacyJob } from './legacy-job.js';
import { decodePayloadSummary, summarizePayload } from './task-payload-summary.js';
import {
  decodeJsonValue,
  parseJson,
  requireJsonObject,
  requireRecord,
  stringifyJson,
} from './record-json.js';

function task(): TaskRecord {
  return {
    id: 'task-long-id-' + 'x'.repeat(300),
    type: 'subtitle_ocr',
    status: 'succeeded',
    stage: '处理完成',
    input: {
      materialId: 'material-long-' + 'm'.repeat(256),
      title: 'LTT 完整视频',
      transcribe: true,
      sourceUrl: 'https://example.test/private?token=do-not-surface',
      transcriptText: 'private task input '.repeat(200),
    },
    output: {
      materialId: 'material-long-' + 'm'.repeat(256),
      revisionId: 'revision-long-' + 'r'.repeat(256),
      segmentCount: 42,
      warnings: ['private output warning '.repeat(100)],
      text: 'private output text '.repeat(1000),
    },
    error: undefined,
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:01:00.000Z',
    runId: 'run-one',
    leaseUntil: undefined,
    attempts: 1,
    nextRunAt: undefined,
    checkpoints: {
      externalPending: false,
      ocrRetries: [{ retry: 1, detail: 'private retry detail '.repeat(100) }],
      ocrWarnings: ['private checkpoint warning '.repeat(100)],
      ocrCleanup: { removed: ['private removed text'], repairs: ['private repair text'] },
      subtitleDeduplication: { changes: ['private change text'] },
      'ocr-frames-large': [{ text: 'private OCR frame text '.repeat(1000) }],
    },
    progress: undefined,
    runAttempt: 1,
    inputVersion: 1,
    history: [
      {
        runId: 'run-one',
        attempt: 1,
        input: { materialId: 'material-long-' + 'm'.repeat(256) },
        status: 'succeeded',
        stage: '处理完成',
        startedAt: '2026-10-30T00:00:00.000Z',
        updatedAt: '2026-10-30T00:01:00.000Z',
        finishedAt: '2026-10-30T00:01:00.000Z',
      },
    ],
    events: [{ type: 'created', at: '2026-10-30T00:00:00.000Z' }],
  };
}

it('validates JSON objects without cloning or treating __proto__ as a setter', () => {
  const json = '{"__proto__":{"ordinary":true},"nested":[1,2]}';
  const parsed: unknown = JSON.parse(json);
  const checked = requireJsonObject(parsed, 'fixture');

  expect(checked).toBe(parsed);
  expect(decodeJsonValue(parsed)).toBe(parsed);
  expect(Object.getPrototypeOf(checked)).toBe(Object.prototype);
  expect(Object.hasOwn(checked, '__proto__')).toBe(true);
  expect(stringifyJson(checked, 'fixture')).toBe(json);

  const encoded = encodeRecord('preferences', 'local', checked);
  const decoded = decodeRecord('preferences', encoded.json);
  expect(stringifyJson(decoded, 'fixture')).toBe(json);

  const job = task();
  Object.defineProperty(job.checkpoints, '__proto__', {
    value: { ordinary: true },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  const encodedJob = encodeRecord('jobs', job.id, job);
  const decodedRecord = requireJsonObject(
    decodeRecord('jobs', encodedJob.json, encodedJob.payloads),
    '任务记录',
  );
  const decodedJob = requireJsonObject(decodedRecord.checkpoints, '任务检查点');
  expect(Object.hasOwn(decodedJob, '__proto__')).toBe(true);
  expect(decodedJob.__proto__).toEqual({ ordinary: true });
});

it('separates large task payloads and keeps only safe summaries in task metadata', () => {
  const original = task();
  const encoded = encodeRecord('jobs', original.id, original);
  const storedRow = requireRecord(parseJson(encoded.json, '任务记录'), '任务记录');
  const summaryText = encoded.payloads.map((payload) => payload.summaryJson).join('\n');

  expect(storedRow).not.toHaveProperty('checkpoints');
  expect(storedRow).not.toHaveProperty('output');
  expect(storedRow).not.toHaveProperty('history');
  expect(JSON.stringify(storedRow)).toContain('private task input');
  expect(encoded.payloads.filter((payload) => payload.kind === 'checkpoint')).toHaveLength(6);
  expect(encoded.payloads.find((payload) => payload.kind === 'output')?.summaryJson).toContain(
    'revision-long-' + 'r'.repeat(256),
  );
  expect(summaryText).not.toContain('private output text');
  expect(summaryText).not.toContain('private output warning');
  expect(summaryText).not.toContain('private OCR frame text');
  expect(encoded.index.inputSummaryJson).toContain('LTT 完整视频');
  expect(encoded.index.inputSummaryJson).not.toContain('private?token');
  expect(encoded.index.inputSummaryJson).not.toContain('transcriptText');

  const full = decodeRecord('jobs', encoded.json, encoded.payloads);
  expect(full).toEqual(JSON.parse(JSON.stringify(original)));

  const checkpointsOnly = decodeRecord('jobs', encoded.json, encoded.payloads, ['checkpoint']);
  expect(checkpointsOnly).toHaveProperty(
    ['checkpoints', 'ocr-frames-large'],
    original.checkpoints['ocr-frames-large'],
  );
  expect(checkpointsOnly).not.toHaveProperty('output');
  expect(checkpointsOnly).not.toHaveProperty('history');
});

it('decodes a task list projection without input, output, checkpoints, or history bodies', () => {
  const job = task();
  const encoded = encodeRecord('jobs', job.id, job);
  const storedRow = requireRecord(parseJson(encoded.json, '任务记录'), '任务记录');
  delete storedRow.input;
  const payloadMetadataRows = encoded.payloads.map(
    ({ collection, recordId, kind, key, byteLength, summaryJson, position }) => ({
      collection,
      recordId,
      kind,
      key,
      byteLength,
      summaryJson,
      position,
    }),
  );

  const decoded = decodeRecordMetadata(
    JSON.stringify(storedRow),
    encoded.index,
    payloadMetadataRows,
    ['externalPending', 'ocrRetries', 'ocrWarnings', 'ocrCleanup', 'subtitleDeduplication'],
  );

  expect(decoded.record).toMatchObject({
    id: job.id,
    status: 'succeeded',
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
  });
  expect(decoded).toMatchObject({
    historyCount: 1,
    inputSummary: { materialId: job.input.materialId, title: job.input.title, transcribe: true },
  });
  expect(decoded.record).not.toHaveProperty('input');
  expect(decoded.record).not.toHaveProperty('output');
  expect(decoded.record).not.toHaveProperty('checkpoints');
  expect(decoded.record).not.toHaveProperty('history');
  expect(decoded.payloads.map((payload) => payload.key)).not.toContain('ocr-frames-large');
  expect(JSON.stringify(decoded)).not.toContain('private');
  expect(decoded.inputSummary.materialId).toBe(job.input.materialId);
});

it('summarizes only the permitted checkpoint fields and never copies arbitrary text', () => {
  const retrySummary = summarizePayload('checkpoint', 'ocrRetries', [
    { message: 'secret response '.repeat(1000) },
  ]);
  const cleanupSummary = summarizePayload('checkpoint', 'ocrCleanup', {
    removed: ['secret background text'],
    repairs: ['secret OCR text'],
    mergedVariants: 5,
  });
  const unknownSummary = summarizePayload('checkpoint', 'frame-1', {
    transcript: 'secret frame text '.repeat(1000),
  });

  expect(retrySummary.arrayLengths).toEqual({ items: 1 });
  expect(cleanupSummary.arrayLengths).toEqual({ removed: 1, repairs: 1 });
  expect(unknownSummary).not.toHaveProperty('fields');
  expect(unknownSummary).not.toHaveProperty('arrayLengths');
  expect(JSON.stringify([retrySummary, cleanupSummary, unknownSummary])).not.toContain('secret');
});

it('round-trips acquired translation counts in the task output summary', () => {
  const output = {
    revisionId: 'revision-one',
    translationCarriedCount: 4,
    translationDroppedCount: 1,
    translationFilledCount: 7,
    translationReplacedCount: 2,
    translationKeptCount: 3,
    translationConflictCount: 1,
    translationNoCueCount: 5,
    translationUnmatchedCueCount: 6,
    translationImportError: '译文导入需要重试',
  };
  const encoded = encodeRecord('jobs', 'task-translation-summary', {
    ...task(),
    id: 'task-translation-summary',
    output,
  });
  const payload = encoded.payloads.find((item) => item.kind === 'output')!;
  const summary = decodePayloadSummary(payload.summaryJson, 'output', '', payload.byteLength);

  expect(summary.fields).toMatchObject(output);
});

it('drops invalid translation summary scalars and bounds the import error string', () => {
  const summary = summarizePayload('output', '', {
    translationCarriedCount: 2,
    translationDroppedCount: -1,
    translationFilledCount: { count: 3 },
    translationImportError: 'x'.repeat(700),
  });

  expect(summary.fields).toEqual({
    translationCarriedCount: 2,
    translationImportError: 'x'.repeat(500),
  });

  const decoded = decodePayloadSummary(
    JSON.stringify({
      shape: 'object',
      byteLength: 900,
      fields: {
        translationDroppedCount: -1,
        translationFilledCount: { count: 3 },
        translationKeptCount: '4',
        translationImportError: 'y'.repeat(700),
      },
    }),
    'output',
    '',
    900,
  );
  expect(decoded.fields).toEqual({ translationImportError: 'y'.repeat(500) });
});

it('normalizes missing legacy task fields only in the migration adapter and preserves stale errors', () => {
  const legacy = {
    ...task(),
    status: 'succeeded',
    error: 'legacy failed run',
    checkpoints: { cache: { value: 'retained' } },
    output: { revisionId: 'retained-output' },
  } as const;
  const {
    events: _events,
    history: _history,
    inputVersion: _inputVersion,
    runAttempt: _runAttempt,
    ...legacyWithoutNewFields
  } = legacy;

  const migrated = normalizeLegacyJob(legacyWithoutNewFields);

  expect(migrated).toMatchObject({
    status: 'succeeded',
    inputVersion: 1,
    runAttempt: 0,
    checkpoints: { cache: { value: 'retained' } },
    output: { revisionId: 'retained-output' },
    events: [],
    history: [
      expect.objectContaining({
        runId: `legacy-${legacy.id}`,
        status: 'failed',
        error: 'legacy failed run',
      }),
    ],
  });
  expect(migrated).not.toHaveProperty('error');
  expect(legacy.error).toBe('legacy failed run');
});

it('rejects new task writes with missing migration defaults', () => {
  const { runAttempt: _runAttempt, ...invalid } = task();
  expect(() => encodeRecord('jobs', invalid.id, invalid)).toThrow('runAttempt');
});

it('round-trips singleton records without task IDs and JSON scalar values unchanged', () => {
  const preferences = { theme: 'system', progress: { current: 3 }, history: ['kept'] };
  const encodedPreferences = encodeRecord('preferences', 'local', preferences);
  const encodedScalar = encodeRecord('userFlags', 'local', false);

  expect(decodeRecord('preferences', encodedPreferences.json)).toEqual(preferences);
  expect(decodeRecord('userFlags', encodedScalar.json)).toBe(false);
  expect(encodedPreferences.index.inputSummaryJson).toBeNull();
  expect(encodedScalar.index.inputSummaryJson).toBeNull();
});
