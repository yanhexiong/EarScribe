import { expect, it } from 'vitest';
import { DerivedNotReadyError } from '@listening/storage';
import { derivedRebuildingEnvelope } from './derived-readiness.js';

it('turns a rebuilding read model into a data-less 200 envelope with progress', () => {
  const error = new DerivedNotReadyError({
    name: 'statistics',
    version: 'statistics-v2',
    state: 'rebuilding',
    cursor: 'attempt_100',
    processed: 40,
    total: 100,
    updatedAt: '2026-11-01T00:00:00.000Z',
    progressPercent: 40,
  });
  expect(derivedRebuildingEnvelope(error, 'req-1')).toEqual({
    data: null,
    rebuilding: {
      name: 'statistics',
      progressPercent: 40,
      processed: 40,
      total: 100,
      message: '正在整理历史记录（40%）',
    },
    requestId: 'req-1',
  });
});

it('leaves every other failure to the error handler', () => {
  expect(derivedRebuildingEnvelope(new Error('boom'), 'req-2')).toBeNull();
});
