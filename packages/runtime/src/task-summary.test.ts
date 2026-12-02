import { expect, it } from 'vitest';
import type { TaskProgressStep } from '@listening/contracts';
import type { RecordMetadata } from '@listening/storage';
import { summarizeTask } from './task-summary.js';

function metadataWithProgressStep(step: TaskProgressStep): RecordMetadata {
  const at = '2026-10-23T10:07:24.509Z';
  return {
    record: {
      id: 'alignment-task',
      type: 'subtitle_ocr',
      status: 'succeeded',
      stage: '本地声学对齐',
      createdAt: at,
      updatedAt: at,
      attempts: 1,
      runAttempt: 1,
      inputVersion: 1,
      progress: {
        runId: 'run-one',
        startedAt: at,
        updatedAt: at,
        currentStepKey: step.key,
        steps: [step],
      },
    },
    historyCount: 0,
    inputSummary: {},
    payloads: [],
  };
}

it('projects safe task metadata without returning large input, output, checkpoints, or history', () => {
  const materialId = 'material_' + 'x'.repeat(512);
  const metadata: RecordMetadata = {
    record: {
      id: 'task-one',
      type: 'subtitle_ocr',
      status: 'succeeded',
      stage: '处理完成',
      createdAt: '2026-10-30T00:00:00.000Z',
      updatedAt: '2026-10-30T00:01:00.000Z',
      attempts: 2,
      runAttempt: 1,
      inputVersion: 1,
    },
    historyCount: 2,
    inputSummary: { materialId, title: 'LTT', transcribe: true },
    payloads: [
      {
        kind: 'output',
        key: '',
        byteLength: 900_000,
        summary: {
          shape: 'object',
          byteLength: 900_000,
          fields: { materialId, segmentCount: 150 },
        },
      },
      {
        kind: 'checkpoint',
        key: 'externalPending',
        byteLength: 4,
        summary: { shape: 'boolean', byteLength: 4, booleanValue: false },
      },
      {
        kind: 'checkpoint',
        key: 'ocrRetries',
        byteLength: 64_000,
        summary: { shape: 'array', byteLength: 64_000, arrayLengths: { items: 8 } },
      },
      {
        kind: 'history',
        key: '',
        byteLength: 45_000,
        summary: { shape: 'array', byteLength: 45_000, arrayLengths: { items: 2 } },
      },
    ],
  };

  const summary = summarizeTask(metadata);

  expect(summary).toMatchObject({
    id: 'task-one',
    type: 'subtitle_ocr',
    status: 'succeeded',
    historyCount: 2,
    inputSummary: { materialId, title: 'LTT', transcribe: true },
    outputSummary: {
      shape: 'object',
      byteLength: 900_000,
      fields: { materialId, segmentCount: 150 },
    },
    checkpointSummary: { externalPending: false, retryCount: 8 },
  });
  expect(summary).not.toHaveProperty('input');
  expect(summary).not.toHaveProperty('output');
  expect(summary).not.toHaveProperty('checkpoints');
  expect(summary).not.toHaveProperty('history');
  expect(summary.inputSummary.materialId).toBe(materialId);
});

it('preserves machine-readable units and fractional progress measurements', () => {
  const at = '2026-10-23T10:07:24.509Z';
  const alignmentSeconds = 545.2373125;
  const summary = summarizeTask(
    metadataWithProgressStep({
      key: 'align',
      label: '本地声学对齐',
      status: 'completed',
      startedAt: at,
      updatedAt: at,
      finishedAt: at,
      completedUnits: alignmentSeconds,
      totalUnits: alignmentSeconds,
      unit: 'seconds',
      processedMs: 1000,
      durationMs: 545237,
      matchedWords: 40,
    }),
  );
  expect(summary.progress?.steps[0]).toMatchObject({
    completedUnits: alignmentSeconds,
    totalUnits: alignmentSeconds,
    unit: 'seconds',
    processedMs: 1000,
    durationMs: 545237,
    matchedWords: 40,
  });
});

it('continues decoding legacy progress steps without a unit', () => {
  const at = '2026-10-23T10:07:24.509Z';
  const step = {
    key: 'legacy',
    label: '旧任务阶段',
    status: 'completed' as const,
    startedAt: at,
    updatedAt: at,
  };
  const summary = summarizeTask(metadataWithProgressStep(step));
  expect(summary.progress?.steps[0]).not.toHaveProperty('unit');
});

it('decodes translation result scalars and drops invalid translation counts', () => {
  const metadata = metadataWithProgressStep({
    key: 'import',
    label: '导入译文',
    status: 'completed',
    startedAt: '2026-10-23T10:07:24.509Z',
    updatedAt: '2026-10-23T10:07:24.509Z',
  });
  metadata.payloads.push({
    kind: 'output',
    key: '',
    byteLength: 300,
    summary: {
      shape: 'object',
      byteLength: 300,
      fields: {
        translationCarriedCount: 2,
        translationFilledCount: 3,
        translationDroppedCount: 4,
        translationKeptCount: 5,
        translationConflictCount: 6,
        translationNoCueCount: 7,
        translationUnmatchedCueCount: 8,
        translationImportError: '字幕轨暂时无法读取',
      },
    },
  });

  const summary = summarizeTask(metadata);

  expect(summary.outputSummary?.fields).toEqual({
    translationCarriedCount: 2,
    translationFilledCount: 3,
    translationDroppedCount: 4,
    translationKeptCount: 5,
    translationConflictCount: 6,
    translationNoCueCount: 7,
    translationUnmatchedCueCount: 8,
    translationImportError: '字幕轨暂时无法读取',
  });
});

it('drops malformed and negative translation summary values at the runtime boundary', () => {
  const metadata = metadataWithProgressStep({
    key: 'import',
    label: '导入译文',
    status: 'completed',
    startedAt: '2026-10-23T10:07:24.509Z',
    updatedAt: '2026-10-23T10:07:24.509Z',
  });
  const fields = {
    translationCarriedCount: 2,
    translationFilledCount: 3,
    translationDroppedCount: 4,
    translationImportError: '字幕轨暂时无法读取',
  };
  Reflect.set(fields, 'translationFilledCount', { count: 3 });
  Reflect.set(fields, 'translationDroppedCount', -1);
  Reflect.set(fields, 'translationImportError', { message: 'invalid scalar' });
  metadata.payloads.push({
    kind: 'output',
    key: '',
    byteLength: 300,
    summary: { shape: 'object', byteLength: 300, fields },
  });

  expect(summarizeTask(metadata).outputSummary?.fields).toEqual({
    translationCarriedCount: 2,
  });
});

it('rejects negative progress measurements and fractional word counts', () => {
  const at = '2026-10-23T10:07:24.509Z';
  const base = {
    key: 'align',
    label: '声学对齐',
    status: 'completed' as const,
    startedAt: at,
    updatedAt: at,
  };

  expect(() => summarizeTask(metadataWithProgressStep({ ...base, completedUnits: -0.25 }))).toThrow(
    '任务进度数值无效：progress step completedUnits',
  );
  expect(() => summarizeTask(metadataWithProgressStep({ ...base, matchedWords: 40.5 }))).toThrow(
    '任务元数据计数无效：progress step matchedWords',
  );
});
