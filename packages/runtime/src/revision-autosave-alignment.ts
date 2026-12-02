import type {
  AudioTextAlignmentResult,
  ExpiredAlignedCue,
  ExpiredUnmatchedText,
} from '@listening/materials';
import type { Segment } from '@listening/contracts';
import type { Runtime } from './runtime.js';
import { runtimeRecordDecoders } from './record-codecs/index.js';

export interface RevisionAlignmentForkResult {
  copied: boolean;
  expiredCues: number;
  expiredUnmatchedText: number;
}

/** Copies revision scoped alignment evidence to a fork, remapping only known segment IDs. */
export function cloneRevisionAlignment(
  runtime: Pick<Runtime, 'store'>,
  sourceRevisionId: string,
  targetRevisionId: string,
  segmentIdMap: ReadonlyMap<string, string>,
): RevisionAlignmentForkResult {
  const alignment = runtime.store.get(
    'alignments',
    sourceRevisionId,
    runtimeRecordDecoders.alignments,
  );
  if (!alignment) return { copied: false, expiredCues: 0, expiredUnmatchedText: 0 };

  const source = runtime.store.read({ aggregate: 'revision', id: sourceRevisionId });
  const target = runtime.store.read({ aggregate: 'revision', id: targetRevisionId });
  return rebindAlignment(
    runtime,
    alignment,
    targetRevisionId,
    segmentIdMap,
    mapRevisionSegments(sourceRevisionId, source.segments),
    mapRevisionSegments(targetRevisionId, target.segments),
    false,
  );
}

/** Reconciles evidence after PATCHing the existing autosave draft; unchanged evidence is not rewritten. */
export function reconcileRevisionAlignment(
  runtime: Pick<Runtime, 'store'>,
  revisionId: string,
  previousSegments: readonly Segment[],
): RevisionAlignmentForkResult {
  const alignment = runtime.store.get('alignments', revisionId, runtimeRecordDecoders.alignments);
  if (!alignment) return { copied: false, expiredCues: 0, expiredUnmatchedText: 0 };
  const current = runtime.store.read({ aggregate: 'revision', id: revisionId });
  const sourceSegments = mapRevisionSegments(revisionId, previousSegments);
  const targetSegments = mapRevisionSegments(revisionId, current.segments);
  const segmentIdMap = new Map(
    [...sourceSegments.keys()].filter((id) => targetSegments.has(id)).map((id) => [id, id]),
  );
  return rebindAlignment(
    runtime,
    alignment,
    revisionId,
    segmentIdMap,
    sourceSegments,
    targetSegments,
    true,
  );
}

function mapRevisionSegments(revisionId: string, segments: readonly Segment[]) {
  return new Map(
    segments
      .filter((segment) => segment.revisionId === revisionId)
      .map((segment) => [segment.id, segment]),
  );
}

function rebindAlignment(
  runtime: Pick<Runtime, 'store'>,
  alignment: AudioTextAlignmentResult,
  targetRevisionId: string,
  segmentIdMap: ReadonlyMap<string, string>,
  sourceSegments: ReadonlyMap<string, Segment>,
  targetSegments: ReadonlyMap<string, Segment>,
  skipUnchanged: boolean,
): RevisionAlignmentForkResult {
  const sourceSegmentsByOffset = [...sourceSegments.entries()].sort(
    (left, right) => left[1].textStartOffset - right[1].textStartOffset,
  );
  const previousExpiredCueCount = alignment.expiredCues?.length ?? 0;
  const previousExpiredTextCount = alignment.expiredUnmatchedText?.length ?? 0;
  const expiredCues = (alignment.expiredCues ?? []).map((cue) => {
    const segmentId = segmentIdMap.get(cue.segmentId);
    const segment = segmentId ? targetSegments.get(segmentId) : undefined;
    return segmentId && segment
      ? {
          ...cue,
          segmentId,
          sourceStartOffset: segment.textStartOffset,
          sourceEndOffset: segment.textEndOffset,
          ordinal: segment.ordinal,
        }
      : cue;
  });
  const activeCues: AudioTextAlignmentResult['segments'] = [];
  for (const cue of alignment.segments) {
    const segmentId = segmentIdMap.get(cue.segmentId);
    const from = sourceSegments.get(cue.segmentId);
    const to = segmentId ? targetSegments.get(segmentId) : undefined;
    if (!segmentId || !from || !to) {
      expiredCues.push(toExpiredCue(cue, from?.ordinal ?? null));
    } else if (segmentChanged(from, to)) {
      expiredCues.push({
        ...cue,
        segmentId,
        sourceStartOffset: to.textStartOffset,
        sourceEndOffset: to.textEndOffset,
        reason: 'no_unique_match',
        ordinal: to.ordinal,
      });
    } else {
      activeCues.push({
        ...cue,
        segmentId,
        sourceStartOffset: to.textStartOffset,
        sourceEndOffset: to.textEndOffset,
      });
    }
  }

  const expiredUnmatchedText = (alignment.expiredUnmatchedText ?? []).map((text) => {
    const segmentId = segmentIdMap.get(text.segmentId);
    const segment = segmentId ? targetSegments.get(segmentId) : undefined;
    return segmentId && segment
      ? {
          ...text,
          segmentId,
          startOffset: segment.textStartOffset,
          endOffset: segment.textEndOffset,
        }
      : text;
  });
  const unmatchedText: AudioTextAlignmentResult['unmatchedText'] = [];
  for (const text of alignment.unmatchedText) {
    if (!text.segmentId) {
      unmatchedText.push(text);
      continue;
    }
    const segmentId = segmentIdMap.get(text.segmentId);
    const from = sourceSegments.get(text.segmentId);
    const to = segmentId ? targetSegments.get(segmentId) : undefined;
    if (!segmentId || !from || !to) {
      expiredUnmatchedText.push(toExpiredUnmatchedText(text));
    } else if (segmentChanged(from, to)) {
      expiredUnmatchedText.push({
        ...text,
        startOffset: to.textStartOffset,
        endOffset: to.textEndOffset,
        segmentId,
        reason: 'no_unique_match',
      });
    } else {
      unmatchedText.push({
        ...text,
        startOffset: shiftOffset(text.startOffset, from, to),
        endOffset: shiftOffset(text.endOffset, from, to),
        segmentId,
      });
    }
  }

  const changedToExpired =
    activeCues.length !== alignment.segments.length ||
    unmatchedText.length !== alignment.unmatchedText.length ||
    expiredCues.length > 0 ||
    expiredUnmatchedText.length > 0;
  const next: AudioTextAlignmentResult = {
    ...alignment,
    status: changedToExpired ? 'needs_review' : alignment.status,
    segments: activeCues,
    words: alignment.words.map((word) =>
      shiftWordOffset(word, sourceSegmentsByOffset, segmentIdMap, targetSegments),
    ),
    unmatchedText,
    ...(expiredCues.length ? { expiredCues } : {}),
    ...(expiredUnmatchedText.length ? { expiredUnmatchedText } : {}),
  };
  if (!skipUnchanged || JSON.stringify(next) !== JSON.stringify(alignment))
    runtime.store.put('alignments', targetRevisionId, next);
  return {
    copied: true,
    expiredCues: expiredCues.length - previousExpiredCueCount,
    expiredUnmatchedText: expiredUnmatchedText.length - previousExpiredTextCount,
  };
}

function segmentChanged(
  from: { text: string; timeStartMs: number | null; timeEndMs: number | null },
  to: { text: string; timeStartMs: number | null; timeEndMs: number | null },
): boolean {
  return (
    from.text !== to.text || from.timeStartMs !== to.timeStartMs || from.timeEndMs !== to.timeEndMs
  );
}

function shiftOffset(
  offset: number,
  from: { textStartOffset: number },
  to: { textStartOffset: number },
): number {
  return offset + to.textStartOffset - from.textStartOffset;
}

function shiftWordOffset(
  word: AudioTextAlignmentResult['words'][number],
  sourceSegments: readonly [string, { textStartOffset: number; textEndOffset: number }][],
  segmentIdMap: ReadonlyMap<string, string>,
  targetSegments: ReadonlyMap<string, { textStartOffset: number }>,
): AudioTextAlignmentResult['words'][number] {
  const [sourceId, source] = findWordSegment(word, sourceSegments) ?? [];
  if (!sourceId || !source) return word;
  const targetId = sourceId ? segmentIdMap.get(sourceId) : undefined;
  const target = targetId ? targetSegments.get(targetId) : undefined;
  if (!sourceId || !target) return word;
  return {
    ...word,
    sourceStartOffset: shiftOffset(word.sourceStartOffset, source, target),
    sourceEndOffset: shiftOffset(word.sourceEndOffset, source, target),
  };
}

function findWordSegment(
  word: AudioTextAlignmentResult['words'][number],
  segments: readonly [string, { textStartOffset: number; textEndOffset: number }][],
): [string, { textStartOffset: number; textEndOffset: number }] | undefined {
  return findContainingSegment(word.sourceStartOffset, word.sourceEndOffset, segments);
}

function findContainingSegment(
  sourceStartOffset: number,
  sourceEndOffset: number,
  segments: readonly [string, { textStartOffset: number; textEndOffset: number }][],
): [string, { textStartOffset: number; textEndOffset: number }] | undefined {
  let start = 0;
  let end = segments.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const entry = segments[middle];
    if (!entry) return undefined;
    const segment = entry[1];
    if (sourceStartOffset < segment.textStartOffset) end = middle;
    else if (sourceStartOffset >= segment.textEndOffset) start = middle + 1;
    else return sourceEndOffset <= segment.textEndOffset ? entry : undefined;
  }
  return undefined;
}

function toExpiredCue(
  cue: AudioTextAlignmentResult['segments'][number],
  ordinal: number | null,
): ExpiredAlignedCue {
  return { ...cue, reason: 'no_unique_match', ordinal };
}

function toExpiredUnmatchedText(
  text: AudioTextAlignmentResult['unmatchedText'][number],
): ExpiredUnmatchedText {
  if (!text.segmentId) throw new Error('未匹配文本没有句子引用，不能标记为过期');
  return { ...text, segmentId: text.segmentId, reason: 'no_unique_match' };
}
