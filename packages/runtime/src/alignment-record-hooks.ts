import type { DatabaseSync } from 'node:sqlite';
import type { AudioTextAlignmentResult, ParsedTextSegment } from '@listening/materials';
import type { Segment } from '@listening/contracts';
import type { RecordDecodeContext, RecordWriteValidator } from '@listening/storage';
import { runtimeRecordDecoders } from './record-codecs/index.js';
import { planAlignmentRepairs } from './alignment-repair-planner.js';

export { planAlignmentRepairs };
export type {
  AlignmentRepairEntry,
  AlignmentRepairReport,
  PlannedAlignmentRepair,
} from './alignment-repair-planner.js';

export const validateAlignmentWrite: RecordWriteValidator = (
  db,
  _collection,
  revisionId,
  value,
) => {
  const context: RecordDecodeContext = {
    collection: 'alignments',
    id: revisionId,
    path: 'record',
  };
  const alignment = decode(runtimeRecordDecoders.alignments, value, context);
  const rows = db
    .prepare("SELECT id FROM state_rows WHERE entity='segments' AND revision_id=?")
    .all(revisionId);
  const ids = new Set<string>();
  for (const row of rows) {
    if (!isObject(row) || typeof row.id !== 'string')
      throw new Error(`修订 ${revisionId} 的句子索引无效`);
    ids.add(row.id);
  }
  const foreign = alignment.segments.find((cue) => !ids.has(cue.segmentId));
  const foreignUnmatched = alignment.unmatchedText.find(
    (entry) => entry.segmentId !== null && !ids.has(entry.segmentId),
  );
  if (foreign || foreignUnmatched) throw new Error('对齐记录包含不属于此修订的句子');
};

export function createAlignmentRecordHooks() {
  return {
    repairRecords: planAlignmentRepairs,
    recordWriteValidators: { alignments: validateAlignmentWrite },
  };
}

export function rebindAlignmentToRevision(
  alignment: AudioTextAlignmentResult,
  sourceSegments: readonly Pick<
    ParsedTextSegment,
    'id' | 'ordinal' | 'text' | 'startOffset' | 'endOffset'
  >[],
  revisionSegments: readonly Pick<
    Segment,
    'id' | 'ordinal' | 'text' | 'textStartOffset' | 'textEndOffset'
  >[],
): AudioTextAlignmentResult {
  const idMap = new Map<string, string>();
  for (const source of sourceSegments) {
    const matches = revisionSegments.filter(
      (segment) =>
        segment.ordinal === source.ordinal &&
        segment.text === source.text &&
        segment.textStartOffset === source.startOffset &&
        segment.textEndOffset === source.endOffset,
    );
    if (matches.length !== 1) throw new Error(`无法将原文第 ${source.ordinal + 1} 句映射到新修订`);
    idMap.set(source.id, matches[0]!.id);
  }
  const segments = alignment.segments.map((cue) => {
    const segmentId = idMap.get(cue.segmentId);
    if (!segmentId) throw new Error('对齐结果引用了不存在于来源文稿的句子');
    return { ...cue, segmentId };
  });
  const unmatchedText = alignment.unmatchedText.map((entry) => {
    if (!entry.segmentId) return entry;
    const segmentId = idMap.get(entry.segmentId);
    if (!segmentId) throw new Error('未匹配文本引用了不存在于来源文稿的句子');
    return { ...entry, segmentId };
  });
  return { ...alignment, segments, unmatchedText };
}

function decode<Value>(
  decoder: (value: unknown, context: RecordDecodeContext) => Value,
  value: unknown,
  context: RecordDecodeContext,
): Value {
  try {
    return decoder(
      typeof value === 'string' ? parseJson(value, `${context.collection}/${context.id}`) : value,
      context,
    );
  } catch (error) {
    throw new Error(
      `记录 ${context.collection}/${context.id} 无法安全修复：${error instanceof Error ? error.message : '格式无效'}`,
      { cause: error },
    );
  }
}

function parseJson(value: string, label: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw new Error(`${label}不是有效的 JSON`, { cause: error });
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
