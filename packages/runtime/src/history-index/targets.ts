import { createHash } from 'node:crypto';
import {
  contextKey,
  normalizeAnswer,
  normalizeLexicalKey,
  type ExpectedOpportunityTag,
  type LinguisticAnalyzerPort,
  type TargetEvidenceSource,
  type TargetLinguisticEvidence,
} from '@listening/domain';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { createSqliteTargetEvidenceSource } from '../target-evidence.js';
import {
  decodeTargetEvidenceInput,
  type TargetEvidenceInputRecord,
} from '../target-evidence-inputs.js';

export interface HistoryTarget {
  blankId: string;
  signature: string;
  lexicalKey: string;
  formTag: ExpectedOpportunityTag | null;
  contextKey: string;
  segmentId: string;
  versionId: string;
  revisionId: string;
  startOffset: number | null;
  endOffset: number | null;
}

const writeStatements = new WeakMap<DatabaseSync, StatementSync>();
const deleteStatements = new WeakMap<DatabaseSync, StatementSync>();

interface TargetSourceRow {
  blank_id: string;
  targetInput: TargetEvidenceInputRecord;
  segment_id: string;
  version_id: string;
  revision_id: string;
  material_id: string;
}

export function readCurrentTargets(
  db: DatabaseSync,
  analyzer: LinguisticAnalyzerPort,
  blankIds?: readonly string[],
  evidenceSource: TargetEvidenceSource = createSqliteTargetEvidenceSource(db, analyzer),
): HistoryTarget[] {
  if (blankIds !== undefined && blankIds.length === 0) return [];
  const rows: unknown[] = [];
  if (blankIds === undefined) {
    rows.push(...readTargetRows(db, ''));
  } else {
    for (let offset = 0; offset < blankIds.length; offset += 400) {
      const batch = blankIds.slice(offset, offset + 400);
      rows.push(
        ...readTargetRows(db, `AND blank.id IN (${batch.map(() => '?').join(',')})`, batch),
      );
    }
  }
  const sources = rows.map(decodeTargetSourceRow).filter(isTargetSourceRow);
  const evidence = evidenceSource.getMany(sources.map((source) => source.targetInput.request));
  return sources.map((source) => {
    const target = evidence.get(source.blank_id);
    if (!target) throw new Error(`挖空目标证据未返回：${source.blank_id}`);
    return projectTarget(source, target);
  });
}

export function readStoredTargets(db: DatabaseSync, blankIds: readonly string[]): HistoryTarget[] {
  if (blankIds.length === 0) return [];
  const results: HistoryTarget[] = [];
  for (let offset = 0; offset < blankIds.length; offset += 400) {
    const batch = blankIds.slice(offset, offset + 400);
    const values = db
      .prepare(
        `SELECT target.blank_id,target.signature,target.lexical_key,target.form_tag,target.context_key,
          target.segment_id,target.version_id,target.revision_id,
          json_extract(blank.json,'$.startOffset') AS start_offset,
          json_extract(blank.json,'$.endOffset') AS end_offset
         FROM history_targets target
         LEFT JOIN state_rows blank ON blank.entity='blanks' AND blank.id=target.blank_id
         WHERE target.blank_id IN (${batch.map(() => '?').join(',')})`,
      )
      .all(...batch);
    results.push(...values.map(decodeStoredTarget));
  }
  return results;
}

export function writeTarget(db: DatabaseSync, target: HistoryTarget): void {
  let statement = writeStatements.get(db);
  if (!statement) {
    statement = db.prepare(`INSERT INTO history_targets(
      blank_id,signature,lexical_key,form_tag,context_key,segment_id,version_id,revision_id
    ) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(blank_id) DO UPDATE SET
      signature=excluded.signature,
      lexical_key=excluded.lexical_key,
      form_tag=excluded.form_tag,
      context_key=excluded.context_key,
      segment_id=excluded.segment_id,
      version_id=excluded.version_id,
      revision_id=excluded.revision_id`);
    writeStatements.set(db, statement);
  }
  statement.run(
    target.blankId,
    target.signature,
    target.lexicalKey,
    target.formTag,
    target.contextKey,
    target.segmentId,
    target.versionId,
    target.revisionId,
  );
}

export function deleteTarget(db: DatabaseSync, blankId: string): void {
  let statement = deleteStatements.get(db);
  if (!statement) {
    statement = db.prepare('DELETE FROM history_targets WHERE blank_id=?');
    deleteStatements.set(db, statement);
  }
  statement.run(blankId);
}

function readTargetRows(
  db: DatabaseSync,
  where: string,
  parameters: readonly string[] = [],
): unknown[] {
  return db
    .prepare(
      `SELECT blank.id AS blank_id, blank.json AS blank_json,
        blank.segment_id AS segment_id, segment.json AS segment_json,
        blank.exercise_version_id AS version_id,
        version.revision_id AS revision_id, revision.material_id AS material_id
      FROM state_rows blank
      JOIN state_rows segment ON segment.entity='segments' AND segment.id=blank.segment_id
      JOIN state_rows version ON version.entity='exerciseVersions' AND version.id=blank.exercise_version_id
      JOIN state_rows revision ON revision.entity='materialRevisions' AND revision.id=version.revision_id
      WHERE blank.entity='blanks' ${where}
      ORDER BY blank.id`,
    )
    .all(...parameters);
}

function decodeTargetSourceRow(value: unknown): TargetSourceRow | null {
  if (
    !isRecord(value) ||
    typeof value.blank_id !== 'string' ||
    typeof value.segment_id !== 'string' ||
    typeof value.version_id !== 'string' ||
    typeof value.revision_id !== 'string' ||
    typeof value.material_id !== 'string'
  )
    throw new Error('错题索引目标关联无效');
  if (typeof value.blank_json !== 'string') throw new Error('错题索引目标挖空数据无效');
  const targetInput = decodeTargetEvidenceInput(
    value.blank_id,
    value.blank_json,
    value.segment_json,
  );
  if (!targetInput) return null;
  return {
    blank_id: value.blank_id,
    targetInput,
    segment_id: value.segment_id,
    version_id: value.version_id,
    revision_id: value.revision_id,
    material_id: value.material_id,
  };
}

function projectTarget(source: TargetSourceRow, target: TargetLinguisticEvidence): HistoryTarget {
  const { request, answer, targetLemma } = source.targetInput;
  const hint = source.targetInput.partOfSpeechHint ?? 'unknown';
  const startOffset = request.targetStartOffset;
  const endOffset = request.targetEndOffset;
  const segmentText = request.contextText;

  const lexicalKey = normalizeLexicalKey(targetLemma || target.lemma || answer);
  const resolvedPartOfSpeech = hint === 'unknown' ? target.partOfSpeech : hint;
  const normalizedAnswer = normalizeAnswer(answer);
  const nounSingular = target.expectedNounSingular
    ? normalizeAnswer(target.expectedNounSingular)
    : null;
  const verbInfinitive = target.expectedVerbInfinitive
    ? normalizeAnswer(target.expectedVerbInfinitive)
    : null;
  const formTag: ExpectedOpportunityTag | null =
    resolvedPartOfSpeech === 'noun' && nounSingular !== null && nounSingular !== normalizedAnswer
      ? 'noun_plural_omission'
      : resolvedPartOfSpeech === 'verb' &&
          verbInfinitive !== null &&
          verbInfinitive !== normalizedAnswer
        ? 'verb_inflection_difference'
        : null;
  const signature = createHash('sha256')
    .update(
      JSON.stringify([
        answer,
        targetLemma,
        hint,
        startOffset,
        endOffset,
        segmentText,
        source.material_id,
        source.segment_id,
        source.version_id,
        source.revision_id,
      ]),
    )
    .digest('hex');

  return {
    blankId: source.blank_id,
    signature,
    lexicalKey,
    formTag,
    contextKey: contextKey({
      materialId: source.material_id,
      segmentId: source.segment_id,
      blankStartOffset: startOffset,
      blankEndOffset: endOffset,
    }),
    segmentId: source.segment_id,
    versionId: source.version_id,
    revisionId: source.revision_id,
    startOffset,
    endOffset,
  };
}

function decodeStoredTarget(value: unknown): HistoryTarget {
  if (
    !isRecord(value) ||
    typeof value.blank_id !== 'string' ||
    typeof value.signature !== 'string' ||
    typeof value.lexical_key !== 'string' ||
    (value.form_tag !== null &&
      value.form_tag !== 'noun_plural_omission' &&
      value.form_tag !== 'verb_inflection_difference') ||
    typeof value.context_key !== 'string' ||
    typeof value.segment_id !== 'string' ||
    typeof value.version_id !== 'string' ||
    typeof value.revision_id !== 'string'
  )
    throw new Error('错题索引目标行格式无效');
  return {
    blankId: value.blank_id,
    signature: value.signature,
    lexicalKey: value.lexical_key,
    formTag: value.form_tag,
    contextKey: value.context_key,
    segmentId: value.segment_id,
    versionId: value.version_id,
    revisionId: value.revision_id,
    startOffset: nullableOffset(value.start_offset, `挖空 ${value.blank_id} 的起点`),
    endOffset: nullableOffset(value.end_offset, `挖空 ${value.blank_id} 的终点`),
  };
}

function nullableOffset(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error(`${label} 格式无效`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTargetSourceRow(value: TargetSourceRow | null): value is TargetSourceRow {
  return value !== null;
}
