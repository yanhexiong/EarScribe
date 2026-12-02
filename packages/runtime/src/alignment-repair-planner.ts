import type { DatabaseSync } from 'node:sqlite';
import type {
  AudioTextAlignmentResult,
  ExpiredAlignedCue,
  ParsedDocument,
} from '@listening/materials';
import type { RecordDecodeContext, RecordRepairPlan } from '@listening/storage';
import { runtimeRecordDecoders } from './record-codecs/index.js';

type AlignmentReason = ExpiredAlignedCue['reason'];

export interface AlignmentRepairEntry {
  revisionId: string;
  segmentId: string;
  action: 'reassociated' | 'expired' | 'already_expired';
  reason: AlignmentReason | null;
  ordinal: number | null;
  candidateCount: number;
  targetSegmentId?: string;
  matchEvidence?: {
    documentId: string;
    ordinal: number;
    exactText: true;
    sourceTime: { startMs: number | null; endMs: number | null };
    targetTime: { startMs: number | null; endMs: number | null };
  };
}

export interface AlignmentRepairReport {
  revisionsExamined: number;
  cuesExamined: number;
  reassociated: number;
  expired: number;
  alreadyExpired: number;
  entries: AlignmentRepairEntry[];
}

export interface PlannedAlignmentRepair extends RecordRepairPlan {
  report: AlignmentRepairReport;
}

interface CurrentSegment {
  id: string;
  ordinal: number;
  text: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
}

interface AlignmentRecordRow {
  id: string;
  json: string;
}

interface RevisionRepairContext {
  revisionId: string;
  alignment: AudioTextAlignmentResult;
  segments: CurrentSegment[];
  currentIds: Set<string>;
  document: ParsedDocument | undefined;
  segmentIdMapping: Map<string, string>;
  expiredIds: Set<string>;
  expiredUnmatchedIds: Set<string>;
  expiredCues: ExpiredAlignedCue[];
  expiredUnmatchedText: NonNullable<AudioTextAlignmentResult['expiredUnmatchedText']>;
  nextSegments: AudioTextAlignmentResult['segments'];
  report: AlignmentRepairReport;
  cleanupExpiredCount: number;
}

interface RevisionRepairResult {
  report: AlignmentRepairReport;
  cleanupExpiredCount: number;
  update?: { id: string; before: string; after: string };
}

export function planAlignmentRepairs(db: DatabaseSync): PlannedAlignmentRepair {
  const alignments = readRecords(db, 'alignments');
  const documents = new Map(readRecords(db, 'documents').map((row) => [row.id, row.json]));
  const plans = alignments.map((row) => planRevisionRepair(db, row, documents.get(row.id)));
  const report = combineReports(
    alignments.length,
    plans.map((plan) => plan.report),
  );
  const updates = plans.flatMap((plan) => (plan.update ? [plan.update] : []));
  const cleanupExpiredCount = plans.reduce((total, plan) => total + plan.cleanupExpiredCount, 0);

  return {
    changedCount: report.reassociated + report.expired + cleanupExpiredCount,
    report,
    apply() {
      const update = db.prepare(
        "UPDATE records SET json=? WHERE collection='alignments' AND id=? AND json=?",
      );
      for (const row of updates) {
        const result = update.run(row.after, row.id, row.before);
        if (result.changes !== 1) throw new Error(`对齐修复期间记录发生变化：${row.id}`);
      }
    },
  };
}

function planRevisionRepair(
  db: DatabaseSync,
  row: AlignmentRecordRow,
  documentJson: string | undefined,
): RevisionRepairResult {
  const context: RecordDecodeContext = {
    collection: 'alignments',
    id: row.id,
    path: 'record',
  };
  const alignment = decode(runtimeRecordDecoders.alignments, row.json, context);
  const segments = readCurrentSegments(db, row.id);
  const repair: RevisionRepairContext = {
    revisionId: row.id,
    alignment,
    segments,
    currentIds: new Set(segments.map((segment) => segment.id)),
    document: parseDocument(documentJson, row.id, alignment.documentId),
    segmentIdMapping: new Map(),
    expiredIds: new Set((alignment.expiredCues ?? []).map((cue) => cue.segmentId)),
    expiredUnmatchedIds: new Set(
      (alignment.expiredUnmatchedText ?? []).map((entry) => entry.segmentId),
    ),
    expiredCues: [...(alignment.expiredCues ?? [])],
    expiredUnmatchedText: [...(alignment.expiredUnmatchedText ?? [])],
    nextSegments: [],
    report: emptyReport(1),
    cleanupExpiredCount: 0,
  };

  appendExistingExpiredEntries(repair);
  repairCues(repair);
  const unmatchedText = repairUnmatchedText(repair);
  const updated: AudioTextAlignmentResult = {
    ...alignment,
    segments: repair.nextSegments,
    unmatchedText,
    ...(repair.expiredCues.length ? { expiredCues: repair.expiredCues } : {}),
    ...(repair.expiredUnmatchedText.length
      ? { expiredUnmatchedText: repair.expiredUnmatchedText }
      : {}),
  };
  return {
    report: repair.report,
    cleanupExpiredCount: repair.cleanupExpiredCount,
    ...(alignmentChanged(alignment, updated)
      ? { update: { id: row.id, before: row.json, after: JSON.stringify(updated) } }
      : {}),
  };
}

function appendExistingExpiredEntries(context: RevisionRepairContext): void {
  for (const expired of context.alignment.expiredCues ?? []) {
    context.report.alreadyExpired++;
    context.report.entries.push({
      revisionId: context.revisionId,
      segmentId: expired.segmentId,
      action: 'already_expired',
      reason: expired.reason,
      ordinal: expired.ordinal,
      candidateCount: 0,
    });
  }
  for (const expired of context.alignment.expiredUnmatchedText ?? []) {
    context.report.alreadyExpired++;
    context.report.entries.push({
      revisionId: context.revisionId,
      segmentId: expired.segmentId,
      action: 'already_expired',
      reason: expired.reason,
      ordinal: null,
      candidateCount: 0,
    });
  }
}

function repairCues(context: RevisionRepairContext): void {
  for (const cue of context.alignment.segments) {
    context.report.cuesExamined++;
    if (context.currentIds.has(cue.segmentId)) {
      context.nextSegments.push(cue);
      continue;
    }
    if (context.expiredIds.has(cue.segmentId)) {
      context.cleanupExpiredCount++;
      continue;
    }
    repairCue(context, cue);
  }
}

function repairCue(
  context: RevisionRepairContext,
  cue: AudioTextAlignmentResult['segments'][number],
): void {
  const sourceMatches =
    context.document?.segments.filter((segment) => segment.id === cue.segmentId) ?? [];
  const sourceCue = sourceMatches.length === 1 ? sourceMatches[0] : undefined;
  const reason = cueFailureReason(context, cue, sourceMatches.length, sourceCue);
  const candidates =
    reason === null && sourceCue
      ? context.segments.filter(
          (segment) =>
            segment.ordinal === sourceCue.ordinal &&
            segment.text === sourceCue.text &&
            overlaps(cue.timeStartMs, cue.timeEndMs, segment.timeStartMs, segment.timeEndMs),
        )
      : [];
  const resolvedReason =
    reason ??
    (candidates.length === 1
      ? null
      : candidates.length === 0
        ? 'no_unique_match'
        : 'ambiguous_match');

  if (resolvedReason === null && sourceCue) {
    const target = candidates[0]!;
    context.segmentIdMapping.set(cue.segmentId, target.id);
    context.nextSegments.push({ ...cue, segmentId: target.id });
    context.report.reassociated++;
    context.report.entries.push({
      revisionId: context.revisionId,
      segmentId: cue.segmentId,
      action: 'reassociated',
      reason: null,
      ordinal: sourceCue.ordinal,
      candidateCount: 1,
      targetSegmentId: target.id,
      matchEvidence: {
        documentId: context.alignment.documentId,
        ordinal: sourceCue.ordinal,
        exactText: true,
        sourceTime: { startMs: cue.timeStartMs, endMs: cue.timeEndMs },
        targetTime: { startMs: target.timeStartMs, endMs: target.timeEndMs },
      },
    });
    return;
  }
  expireCue(
    context,
    cue,
    resolvedReason ?? 'no_unique_match',
    sourceCue?.ordinal ?? null,
    candidates.length,
  );
}

function cueFailureReason(
  context: RevisionRepairContext,
  cue: AudioTextAlignmentResult['segments'][number],
  sourceCount: number,
  sourceCue: ParsedDocument['segments'][number] | undefined,
): AlignmentReason | null {
  if (!context.document) return 'source_evidence_missing';
  if (
    !sourceCue ||
    context.document.text.slice(sourceCue.startOffset, sourceCue.endOffset) !== sourceCue.text
  )
    return sourceCount > 1 ? 'ambiguous_match' : 'source_cue_missing';
  if (
    cue.sourceStartOffset !== sourceCue.startOffset ||
    cue.sourceEndOffset !== sourceCue.endOffset
  )
    return 'source_cue_missing';
  if (!validInterval(cue.timeStartMs, cue.timeEndMs)) return 'invalid_time_range';
  return null;
}

function expireCue(
  context: RevisionRepairContext,
  cue: AudioTextAlignmentResult['segments'][number],
  reason: AlignmentReason,
  ordinal: number | null,
  candidateCount: number,
): void {
  context.expiredCues.push({ ...cue, reason, ordinal });
  context.expiredIds.add(cue.segmentId);
  context.report.expired++;
  context.report.entries.push({
    revisionId: context.revisionId,
    segmentId: cue.segmentId,
    action: 'expired',
    reason,
    ordinal,
    candidateCount,
  });
}

function repairUnmatchedText(
  context: RevisionRepairContext,
): AudioTextAlignmentResult['unmatchedText'] {
  return context.alignment.unmatchedText.map((entry) => {
    if (!entry.segmentId || context.currentIds.has(entry.segmentId)) return entry;
    const mappedId = context.segmentIdMapping.get(entry.segmentId);
    if (mappedId) return { ...entry, segmentId: mappedId };
    if (!context.expiredUnmatchedIds.has(entry.segmentId)) {
      expireUnmatchedText(context, entry.segmentId, entry);
    } else {
      context.cleanupExpiredCount++;
      context.report.alreadyExpired++;
      context.report.entries.push({
        revisionId: context.revisionId,
        segmentId: entry.segmentId,
        action: 'already_expired',
        reason: null,
        ordinal: null,
        candidateCount: 0,
      });
    }
    return { ...entry, segmentId: null };
  });
}

function expireUnmatchedText(
  context: RevisionRepairContext,
  segmentId: string,
  entry: AudioTextAlignmentResult['unmatchedText'][number],
): void {
  context.expiredUnmatchedIds.add(segmentId);
  const reason =
    context.expiredCues.find((cue) => cue.segmentId === segmentId)?.reason ??
    'source_evidence_missing';
  context.expiredUnmatchedText.push({ ...entry, segmentId, reason });
  context.report.expired++;
  context.report.entries.push({
    revisionId: context.revisionId,
    segmentId,
    action: 'expired',
    reason,
    ordinal: null,
    candidateCount: 0,
  });
}

function alignmentChanged(
  before: AudioTextAlignmentResult,
  after: AudioTextAlignmentResult,
): boolean {
  return (
    after.segments.length !== before.segments.length ||
    after.segments.some((cue, index) => cue.segmentId !== before.segments[index]?.segmentId) ||
    (after.expiredCues?.length ?? 0) !== (before.expiredCues?.length ?? 0) ||
    (after.expiredUnmatchedText?.length ?? 0) !== (before.expiredUnmatchedText?.length ?? 0) ||
    after.unmatchedText.some(
      (entry, index) => entry.segmentId !== before.unmatchedText[index]?.segmentId,
    )
  );
}

function combineReports(
  revisions: number,
  reports: AlignmentRepairReport[],
): AlignmentRepairReport {
  const combined = emptyReport(revisions);
  for (const report of reports) {
    combined.cuesExamined += report.cuesExamined;
    combined.reassociated += report.reassociated;
    combined.expired += report.expired;
    combined.alreadyExpired += report.alreadyExpired;
    combined.entries.push(...report.entries);
  }
  return combined;
}

function emptyReport(revisionsExamined: number): AlignmentRepairReport {
  return {
    revisionsExamined,
    cuesExamined: 0,
    reassociated: 0,
    expired: 0,
    alreadyExpired: 0,
    entries: [],
  };
}

function parseDocument(
  json: string | undefined,
  revisionId: string,
  documentId: string,
): ParsedDocument | undefined {
  if (json === undefined) return undefined;
  const context: RecordDecodeContext = { collection: 'documents', id: revisionId, path: 'record' };
  const document = decode(runtimeRecordDecoders.documents, json, context);
  return document.id === documentId ? document : undefined;
}

function readCurrentSegments(db: DatabaseSync, revisionId: string): CurrentSegment[] {
  const rows = db
    .prepare(
      "SELECT id,json FROM state_rows WHERE entity='segments' AND revision_id=? ORDER BY position",
    )
    .all(revisionId);
  return rows.map((row) => {
    if (!isObject(row) || typeof row.id !== 'string' || typeof row.json !== 'string')
      throw new Error(`修订 ${revisionId} 的句子记录无效`);
    const value = parseJson(row.json, `修订 ${revisionId} 的句子`);
    if (
      !isObject(value) ||
      value.id !== row.id ||
      value.revisionId !== revisionId ||
      typeof value.ordinal !== 'number' ||
      !Number.isSafeInteger(value.ordinal) ||
      typeof value.text !== 'string'
    )
      throw new Error(`修订 ${revisionId} 的句子字段无效`);
    return {
      id: row.id,
      ordinal: value.ordinal,
      text: value.text,
      timeStartMs: nullableTime(value.timeStartMs),
      timeEndMs: nullableTime(value.timeEndMs),
    };
  });
}

function readRecords(db: DatabaseSync, collection: string): AlignmentRecordRow[] {
  const rows = db
    .prepare('SELECT id,json FROM records WHERE collection=? ORDER BY id')
    .all(collection);
  return rows.map((row) => {
    if (!isObject(row) || typeof row.id !== 'string' || typeof row.json !== 'string')
      throw new Error(`数据库 ${collection} 记录行无效`);
    return { id: row.id, json: row.json };
  });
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

function validInterval(start: number | null, end: number | null): start is number {
  return (
    start !== null && end !== null && Number.isFinite(start) && Number.isFinite(end) && end > start
  );
}

function overlaps(
  leftStart: number | null,
  leftEnd: number | null,
  rightStart: number | null,
  rightEnd: number | null,
): boolean {
  return (
    validInterval(leftStart, leftEnd) &&
    validInterval(rightStart, rightEnd) &&
    Math.max(leftStart, rightStart) < Math.min(leftEnd!, rightEnd!)
  );
}

function nullableTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
