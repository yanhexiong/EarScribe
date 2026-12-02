import {
  createEmptyState,
  type Material,
  type MaterialRevision,
  type Segment,
} from '@listening/contracts';
import { describe, expect, it } from 'vitest';
import { SqliteStore } from './index.js';
import { encodeState } from './state-codec.js';
import { canonicalJson, isEntityPayload, isParsedStateData, isStateData } from './state-json.js';

const timestamp = '2026-10-29T00:00:00.000Z';

function stateWithSegment(): { state: ReturnType<typeof createEmptyState>; segment: Segment } {
  const state = createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: timestamp });
  const material: Material = {
    id: 'material-1',
    learnerId: 'local',
    title: 'Synthetic material',
    source: 'manual',
    sourceItemId: null,
    sourceUrl: null,
    series: null,
    chapter: null,
    narrator: null,
    language: 'en',
    difficulty: null,
    intendedUse: 'unknown',
    mediaId: null,
    durationMs: 1000,
    currentRevisionId: 'revision-1',
    createdAt: timestamp,
    updatedAt: timestamp,
    archivedAt: null,
  };
  const revision: MaterialRevision = {
    id: 'revision-1',
    materialId: material.id,
    revisionNumber: 1,
    parentRevisionId: null,
    version: 1,
    rawText: null,
    transcriptText: null,
    correctedText: 'A sentence.',
    transcriptKind: 'provided',
    status: 'draft',
    createdAt: timestamp,
    publishedAt: null,
    archivedAt: null,
  };
  const segment: Segment = {
    id: 'segment-1',
    revisionId: revision.id,
    ordinal: 1,
    text: 'A sentence.',
    textStartOffset: 0,
    textEndOffset: 11,
    timeStartMs: null,
    timeEndMs: null,
    alignmentStatus: 'needs_review',
    excludedFromExercises: false,
    createdAt: timestamp,
    alignmentReview: {
      engine: 'synthetic',
      confidence: null,
      needsListeningReview: false,
      reasons: [],
    },
  };
  state.materials.push(material);
  state.materialRevisions.push(revision);
  return { state, segment };
}

describe('JSON boundary optional fields', () => {
  it('accepts legacy blanks without selection and validates new selection values', () => {
    const blank = {
      id: 'blank-one',
      exerciseVersionId: 'version-one',
      segmentId: 'segment-one',
      answer: 'dogs',
    };
    expect(isEntityPayload('blanks', blank)).toBe(true);
    expect(
      isEntityPayload('blanks', {
        ...blank,
        selection: {
          model: 'cloze-selection-v1',
          pMiss: 0.6,
          reasons: ['弱读'],
          features: { weakWord: 0.8 },
        },
      }),
    ).toBe(true);
    expect(isEntityPayload('blanks', { ...blank, selection: { model: 'v1', pMiss: 1.1 } })).toBe(
      false,
    );
    expect(
      isEntityPayload('blanks', {
        ...blank,
        selection: { model: 'v1', pMiss: 0.5, reasons: ['a', 'b', 'c', 'd'], features: {} },
      }),
    ).toBe(false);
    expect(
      isEntityPayload('blanks', {
        ...blank,
        selection: { model: 'v1', pMiss: 0.5, reasons: [], features: { weakWord: 'high' } },
      }),
    ).toBe(false);
  });

  it('reports malformed selection when reading a normalized blank row', () => {
    const store = new SqliteStore(':memory:', () =>
      createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: timestamp }),
    );
    try {
      store.db.prepare('INSERT INTO state_rows(entity,id,position,json) VALUES(?,?,?,?)').run(
        'blanks',
        'blank-invalid-selection',
        0,
        JSON.stringify({
          id: 'blank-invalid-selection',
          exerciseVersionId: 'version-one',
          segmentId: 'segment-one',
          answer: 'dogs',
          selection: {
            model: 'cloze-selection-v1',
            pMiss: 1.1,
            reasons: [],
            features: {},
          },
        }),
      );
      expect(() => store.readFullSnapshot()).toThrow(
        '数据库完整快照的实体格式无效：blanks/blank-invalid-selection',
      );
    } finally {
      store.close();
    }
  });

  it('accepts a boolean pending translation marker and rejects other values', () => {
    const { segment } = stateWithSegment();
    expect(isEntityPayload('segments', { ...segment, translationNeedsReview: true })).toBe(true);
    expect(isEntityPayload('segments', { ...segment, translationNeedsReview: 'pending' })).toBe(
      false,
    );
  });

  it('uses the same omitted-key semantics for canonical hashes', () => {
    expect(canonicalJson({ optional: undefined, required: 1 })).toBe(
      canonicalJson({ required: 1 }),
    );
  });

  it('omits an undefined optional object property during normalized persistence', () => {
    const { state, segment } = stateWithSegment();
    Object.defineProperty(segment.alignmentReview!, 'modelSha256', {
      value: undefined,
      enumerable: true,
    });
    state.segments.push(segment);

    const encoded = encodeState(state);
    const row = encoded.rows.find((entry) => entry.entity === 'segments');
    expect(row).toBeDefined();
    expect(JSON.parse(row!.json).alignmentReview).not.toHaveProperty('modelSha256');
  });

  it('rejects an undefined required relation and an undefined array item', () => {
    const { state, segment } = stateWithSegment();
    Object.defineProperty(segment, 'revisionId', { value: undefined, enumerable: true });
    state.segments.push(segment);
    expect(() => encodeState(state)).toThrow('应用状态格式无效或缺少必要的关联字段');

    const arrayItemState: unknown = { ...stateWithSegment().state, materials: [undefined] };
    expect(() => encodeState(arrayItemState)).toThrow('应用状态格式无效或缺少必要的关联字段');
  });
});

describe('already parsed snapshot values', () => {
  it('still rejects numbers that overflow to Infinity during JSON.parse', () => {
    const template = { records: [] as Array<{ score: number }> };
    const restored: unknown = JSON.parse('{"records":[{"score":1e400}]}');
    expect(isStateData(restored, template)).toBe(false);
    expect(isParsedStateData(restored, template)).toBe(false);
  });

  it('keeps entity field checks for parsed database rows', () => {
    const template = { materials: [] as Array<{ id: string; learnerId: string }> };
    expect(isParsedStateData({ materials: [{ id: 'material-one' }] }, template)).toBe(false);
    expect(
      isParsedStateData({ materials: [{ id: 'material-one', learnerId: 'local' }] }, template),
    ).toBe(true);
  });
});

it('validates new translation origins while preserving legacy rows without origin', () => {
  const row = {
    revisionId: 'r',
    segmentId: 's',
    text: '译文',
    source: 'subtitle',
    updatedAt: timestamp,
  };
  expect(isEntityPayload('translations', row)).toBe(true);
  for (const origin of [
    { kind: 'user' },
    { kind: 'ocr' },
    { kind: 'model', model: 'test' },
    { kind: 'subtitle_file', fileName: 'captions.srt' },
    { kind: 'caption_track', trackLanguage: 'zh' },
  ])
    expect(isEntityPayload('translations', { ...row, origin })).toBe(true);
  for (const origin of [
    null,
    { kind: 'other' },
    { kind: 'model' },
    { kind: 'subtitle_file', fileName: 3 },
  ])
    expect(isEntityPayload('translations', { ...row, origin })).toBe(false);
});
