import type { PartOfSpeech } from '@listening/contracts';
import type { TargetEvidenceRequest } from '@listening/domain';
import type { DatabaseSync } from 'node:sqlite';

export interface TargetEvidenceInputRecord {
  request: TargetEvidenceRequest;
  answer: string;
  partOfSpeechHint?: PartOfSpeech;
  targetLemma: string | null;
}

const parameterLimit = 400;

/** Reads and validates the source fields needed to derive one blank's linguistic evidence. */
export function readTargetEvidenceInputs(
  db: DatabaseSync,
  blankIds: readonly string[],
): TargetEvidenceInputRecord[] {
  const result: TargetEvidenceInputRecord[] = [];
  for (let offset = 0; offset < blankIds.length; offset += parameterLimit) {
    const batch = blankIds.slice(offset, offset + parameterLimit);
    if (batch.length === 0) continue;
    const rows = db
      .prepare(
        `SELECT blank.id AS blank_id, blank.json AS blank_json, segment.json AS segment_json
        FROM state_rows blank
        LEFT JOIN state_rows segment
          ON segment.entity='segments' AND segment.id=blank.segment_id
        WHERE blank.entity='blanks' AND blank.id IN (${batch.map(() => '?').join(',')})`,
      )
      .all(...batch);
    for (const row of rows) {
      if (!isRecord(row) || typeof row.blank_id !== 'string' || typeof row.blank_json !== 'string')
        throw new Error('目标证据中的挖空行格式无效');
      const input = decodeTargetEvidenceInput(row.blank_id, row.blank_json, row.segment_json);
      if (input) result.push(input);
    }
  }
  return result;
}

export function decodeTargetEvidenceInput(
  blankId: string,
  blankJson: string,
  segmentJson: unknown,
): TargetEvidenceInputRecord | null {
  const blank = parseObject(blankJson, '挖空');
  if (
    blank.id !== blankId ||
    typeof blank.answer !== 'string' ||
    !isSafeOffset(blank.startOffset) ||
    !isSafeOffset(blank.endOffset) ||
    blank.endOffset < blank.startOffset
  )
    throw new Error('目标证据中的挖空字段无效');
  const partOfSpeechHint = parsePartOfSpeechHint(blank.partOfSpeechHint);
  if (segmentJson === null || segmentJson === undefined) return null;
  if (typeof segmentJson !== 'string') throw new Error('目标证据中的句子行格式无效');
  const segment = parseObject(segmentJson, '句子');
  if (typeof segment.text !== 'string') throw new Error('目标证据中的句子文本无效');
  const targetLemma = nullableString(blank.targetLemma, '目标词元');
  return {
    request: {
      blankId,
      contextText: segment.text,
      targetStartOffset: blank.startOffset,
      targetEndOffset: blank.endOffset,
      expectedAnswer: blank.answer,
      ...(partOfSpeechHint === undefined ? {} : { partOfSpeechHint }),
    },
    answer: blank.answer,
    ...(partOfSpeechHint === undefined ? {} : { partOfSpeechHint }),
    targetLemma,
  };
}

function parseObject(json: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new Error(`目标证据中的${label}JSON无效`, { cause: error });
  }
  if (!isRecord(value)) throw new Error(`目标证据中的${label}格式无效`);
  return value;
}

function parsePartOfSpeechHint(value: unknown): PartOfSpeech | undefined {
  if (value === undefined) return undefined;
  if (
    value === 'noun' ||
    value === 'verb' ||
    value === 'adjective' ||
    value === 'adverb' ||
    value === 'other' ||
    value === 'unknown'
  )
    return value;
  throw new Error('目标证据中的词性提示无效');
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  throw new Error(`目标证据中的${label}无效`);
}

function isSafeOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
