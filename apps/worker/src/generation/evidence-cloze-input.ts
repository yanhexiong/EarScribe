import type { Segment } from '@listening/contracts';
import {
  getEvidenceHistoryTerms,
  type AlignedWord,
  type AudioTextAlignmentResult,
  type RuleClozeOptions,
  type WordAttemptHistory,
} from '@listening/materials';
import { readClozeAnswerHistory } from '@listening/storage';
import type { Runtime } from '@listening/runtime';
import { runtimeRecordDecoders } from '@listening/runtime';

export interface EvidenceSegmentRange {
  segmentId: string;
  startOffset: number;
  endOffset: number;
}

export interface EvidenceClozeSources {
  text: string;
  segmentRanges: EvidenceSegmentRange[];
  alignedWords?: AlignedWord[];
  alignmentValid: boolean;
  history?: Readonly<Record<string, WordAttemptHistory>>;
}

export interface ReadEvidenceClozeInput {
  runtime: Pick<Runtime, 'store'>;
  learnerId: string;
  revisionId: string;
  segments: readonly Segment[];
  options: RuleClozeOptions;
  now?: string;
}

const dayMs = 24 * 60 * 60 * 1000;

export function readEvidenceClozeInput(input: ReadEvidenceClozeInput): EvidenceClozeSources {
  const document = joinSegments(input.segments);
  const terms = getEvidenceHistoryTerms(document.text, input.options);
  const { alignment, historyRows } = input.runtime.store.readTransaction(() => ({
    alignment: input.runtime.store.get(
      'alignments',
      input.revisionId,
      runtimeRecordDecoders.alignments,
    ),
    historyRows: terms.length
      ? readClozeAnswerHistory(input.runtime.store.db, input.learnerId, terms)
      : [],
  }));
  const audio = readCurrentAlignedWords(input.segments, document.segmentRanges, alignment);
  const history = aggregateWordHistory(historyRows, input.now ?? new Date().toISOString());
  return { ...document, ...audio, ...(history ? { history } : {}) };
}

function joinSegments(
  segments: readonly Segment[],
): Pick<EvidenceClozeSources, 'text' | 'segmentRanges'> {
  let text = '';
  const segmentRanges: EvidenceSegmentRange[] = [];
  for (const segment of segments) {
    if (segmentRanges.length > 0) text += '\n';
    const startOffset = text.length;
    text += segment.text;
    segmentRanges.push({
      segmentId: segment.id,
      startOffset,
      endOffset: text.length,
    });
  }
  return { text, segmentRanges };
}

function readCurrentAlignedWords(
  segments: readonly Segment[],
  ranges: readonly EvidenceSegmentRange[],
  alignment: AudioTextAlignmentResult | undefined,
): Pick<EvidenceClozeSources, 'alignedWords' | 'alignmentValid'> {
  if (!alignment) return { alignmentValid: false };
  const segmentsById = new Map(segments.map((segment) => [segment.id, segment]));
  const rangesById = new Map(ranges.map((range) => [range.segmentId, range]));
  const expiredIds = new Set((alignment.expiredCues ?? []).map((cue) => cue.segmentId));
  const validCues = new Map<
    string,
    { sourceStartOffset: number; sourceEndOffset: number; timeStartMs: number; timeEndMs: number }
  >();
  for (const cue of alignment.segments) {
    const segment = segmentsById.get(cue.segmentId);
    if (
      !segment ||
      expiredIds.has(cue.segmentId) ||
      !['aligned', 'needs_review', 'manual'].includes(cue.status) ||
      cue.timeStartMs === null ||
      cue.timeEndMs === null ||
      cue.timeEndMs <= cue.timeStartMs ||
      cue.sourceStartOffset !== segment.textStartOffset ||
      cue.sourceEndOffset !== segment.textEndOffset ||
      (segment.timeStartMs !== null &&
        segment.timeEndMs !== null &&
        segment.timeEndMs <= segment.timeStartMs) ||
      (segment.timeStartMs !== null && cue.timeEndMs <= segment.timeStartMs) ||
      (segment.timeEndMs !== null && cue.timeStartMs >= segment.timeEndMs)
    )
      continue;
    validCues.set(cue.segmentId, {
      sourceStartOffset: cue.sourceStartOffset,
      sourceEndOffset: cue.sourceEndOffset,
      timeStartMs: cue.timeStartMs,
      timeEndMs: cue.timeEndMs,
    });
  }
  if (validCues.size === 0) return { alignmentValid: false };

  const alignedWords: AlignedWord[] = [];
  const sourceOrderedWords = [...alignment.words].sort(
    (left, right) => left.sourceStartOffset - right.sourceStartOffset,
  );
  for (const word of sourceOrderedWords) {
    if (
      !['aligned', 'needs_review'].includes(word.status) ||
      word.timeStartMs === null ||
      word.timeEndMs === null ||
      word.timeStartMs < 0 ||
      word.timeEndMs <= word.timeStartMs ||
      word.timeEndMs - word.timeStartMs < 30 ||
      word.timeEndMs - word.timeStartMs > 2000
    )
      continue;
    for (const [segmentId, cue] of validCues) {
      if (
        word.sourceStartOffset < cue.sourceStartOffset ||
        word.sourceEndOffset > cue.sourceEndOffset ||
        word.timeStartMs < cue.timeStartMs ||
        word.timeEndMs > cue.timeEndMs
      )
        continue;
      const segment = segmentsById.get(segmentId);
      const range = rangesById.get(segmentId);
      if (!segment || !range) continue;
      if (
        (segment.timeStartMs !== null && word.timeStartMs < segment.timeStartMs) ||
        (segment.timeEndMs !== null && word.timeEndMs > segment.timeEndMs)
      )
        continue;
      const localStart = word.sourceStartOffset - segment.textStartOffset;
      const localEnd = word.sourceEndOffset - segment.textStartOffset;
      if (normalizeWord(segment.text.slice(localStart, localEnd)) !== normalizeWord(word.text))
        continue;
      const shift = range.startOffset - segment.textStartOffset;
      alignedWords.push({
        ...word,
        sourceStartOffset: word.sourceStartOffset + shift,
        sourceEndOffset: word.sourceEndOffset + shift,
      });
      break;
    }
  }
  return { alignedWords, alignmentValid: true };
}

function aggregateWordHistory(
  rows: readonly {
    target: string;
    correctCount: number;
    incorrectCount: number;
    lastAttemptAt: string;
  }[],
  now: string,
): Readonly<Record<string, WordAttemptHistory>> | undefined {
  if (rows.length === 0) return undefined;
  const nowMs = Date.parse(now);
  const history: Record<string, WordAttemptHistory> = {};
  for (const row of rows) {
    const lastMs = Date.parse(row.lastAttemptAt);
    history[row.target] = {
      correctCount: row.correctCount,
      incorrectCount: row.incorrectCount,
      daysSinceLastAttempt:
        Number.isFinite(lastMs) && Number.isFinite(nowMs)
          ? Math.max(0, (nowMs - lastMs) / dayMs)
          : 0,
    };
  }
  return history;
}

function normalizeWord(value: string): string {
  return value.toLocaleLowerCase('en-US').replace(/[’]/gu, "'");
}
