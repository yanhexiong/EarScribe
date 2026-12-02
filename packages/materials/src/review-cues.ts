import type { MaterialRevision, ReviewCue, Segment } from '@listening/contracts';
import type { AlignedWord, AudioTextAlignmentResult } from './types.js';
import { countClozeWords } from './cloze.js';
import { splitClauseRanges, type TextSegmentationOptions } from './text-processing.js';
export interface ReviewCueInput {
  segment: {
    id: string;
    text: string;
    textStartOffset: number;
    timeStartMs: number | null;
    timeEndMs: number | null;
    playbackStartMs?: number | null;
    playbackEndMs?: number | null;
  };
  blank: { id: string; startOffset: number; endOffset: number };
  words?: readonly AlignedWord[];
  segmentation?: TextSegmentationOptions;
}

/** Preserve word times across unchanged paragraph copies, rebasing global text offsets. */
export interface ReviewAlignmentResolution {
  words: readonly AlignedWord[];
  expired: boolean;
}

export interface ReviewAlignmentInput {
  segment: Pick<
    Segment,
    | 'revisionId'
    | 'ordinal'
    | 'text'
    | 'textStartOffset'
    | 'textEndOffset'
    | 'timeStartMs'
    | 'timeEndMs'
  >;
  revisions: readonly Pick<
    MaterialRevision,
    'id' | 'materialId' | 'parentRevisionId' | 'correctedText'
  >[];
  segments: readonly Pick<
    Segment,
    | 'revisionId'
    | 'ordinal'
    | 'text'
    | 'textStartOffset'
    | 'textEndOffset'
    | 'timeStartMs'
    | 'timeEndMs'
  >[];
  alignmentForRevision: (id: string) => AudioTextAlignmentResult | undefined;
}

export function resolveReviewWords(input: ReviewAlignmentInput): readonly AlignedWord[] {
  return resolveReviewAlignment(input).words;
}

export function resolveReviewAlignment(input: ReviewAlignmentInput): ReviewAlignmentResolution {
  const { segment, revisions, segments, alignmentForRevision } = input;
  const original = revisions.find((revision) => revision.id === segment.revisionId);
  if (!original) return { words: [], expired: false };
  let revision: (typeof revisions)[number] | undefined = original;
  const visited = new Set<string>();
  while (revision && !visited.has(revision.id)) {
    visited.add(revision.id);
    if (revision.materialId !== original.materialId) return { words: [], expired: false };
    const sameSegment = segments.find(
      (candidate) =>
        candidate.revisionId === revision!.id &&
        candidate.ordinal === segment.ordinal &&
        candidate.text === segment.text &&
        candidate.timeStartMs === segment.timeStartMs &&
        candidate.timeEndMs === segment.timeEndMs,
    );
    if (
      !sameSegment ||
      revision.correctedText.slice(sameSegment.textStartOffset, sameSegment.textEndOffset) !==
        segment.text
    )
      return { words: [], expired: false };
    const alignment = alignmentForRevision(revision.id);
    if (alignment) {
      const originalRange = alignment.segments.find(
        (candidate) =>
          candidate.sourceStartOffset === sameSegment.textStartOffset &&
          candidate.sourceEndOffset === sameSegment.textEndOffset,
      );
      const overlapsExpiredCue =
        (alignment.expiredCues ?? []).some(
          (cue) =>
            cue.sourceStartOffset < sameSegment.textEndOffset &&
            cue.sourceEndOffset > sameSegment.textStartOffset,
        ) ||
        (alignment.expiredUnmatchedText ?? []).some(
          (entry) =>
            entry.startOffset < sameSegment.textEndOffset &&
            entry.endOffset > sameSegment.textStartOffset,
        );
      if (
        !originalRange ||
        originalRange.timeStartMs !== segment.timeStartMs ||
        originalRange.timeEndMs !== segment.timeEndMs ||
        overlapsExpiredCue
      )
        return { words: [], expired: overlapsExpiredCue };
      const delta = segment.textStartOffset - sameSegment.textStartOffset;
      return {
        expired: false,
        words: alignment.words
          .filter(
            (word) =>
              word.sourceStartOffset >= sameSegment.textStartOffset &&
              word.sourceEndOffset <= sameSegment.textEndOffset,
          )
          .map((word) => ({
            ...word,
            sourceStartOffset: word.sourceStartOffset + delta,
            sourceEndOffset: word.sourceEndOffset + delta,
          })),
      };
    }
    const parentId: string | null = revision.parentRevisionId;
    revision = parentId ? revisions.find((candidate) => candidate.id === parentId) : undefined;
  }
  return { words: [], expired: false };
}
function normalizedWord(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'’]/gu, '')
    .replace(/’/g, "'");
}
/** Use source offsets and existing acoustic word timestamps; never interpolate missing time. */
export function buildReviewCues({
  segment,
  blank,
  words = [],
  segmentation,
}: ReviewCueInput): ReviewCue[] {
  const ranges = splitClauseRanges(segment.text, segmentation);
  const nonempty = ranges.filter((range) => segment.text.slice(range.start, range.end).trim());
  return nonempty.map((range, ordinal) => {
    const overlapStart = Math.max(range.start, blank.startOffset),
      overlapEnd = Math.min(range.end, blank.endOffset);
    const hidden = overlapStart < overlapEnd;
    const clozeText = hidden
      ? segment.text.slice(range.start, overlapStart) +
        '{{blank:' +
        blank.id +
        '}}' +
        segment.text.slice(overlapEnd, range.end)
      : segment.text.slice(range.start, range.end);
    const from = segment.textStartOffset + range.start,
      to = segment.textStartOffset + range.end;
    const matched = words.filter(
      (word) =>
        word.sourceStartOffset >= from &&
        word.sourceEndOffset <= to &&
        word.sourceEndOffset > word.sourceStartOffset &&
        word.status !== 'unmatched' &&
        word.timeStartMs !== null &&
        word.timeEndMs !== null &&
        Number.isFinite(word.timeStartMs) &&
        Number.isFinite(word.timeEndMs) &&
        word.timeStartMs >= 0 &&
        word.timeEndMs > word.timeStartMs &&
        normalizedWord(
          segment.text.slice(
            word.sourceStartOffset - segment.textStartOffset,
            word.sourceEndOffset - segment.textStartOffset,
          ),
        ) === normalizedWord(word.text),
    );
    let timeStartMs: number | null = null,
      timeEndMs: number | null = null,
      timing: ReviewCue['timing'] = 'unavailable';
    const tokens = [
      ...new Intl.Segmenter('en', { granularity: 'word' }).segment(
        segment.text.slice(range.start, range.end),
      ),
    ].filter((token) => token.isWordLike);
    const boundaryCovered = (token: (typeof tokens)[number] | undefined) =>
      token &&
      matched.some(
        (word) =>
          word.sourceStartOffset <= from + token.index &&
          word.sourceEndOffset >= from + token.index + token.segment.length,
      );
    if (matched.length && boundaryCovered(tokens[0]) && boundaryCovered(tokens.at(-1))) {
      timeStartMs = Math.min(...matched.map((word) => word.timeStartMs!));
      timeEndMs = Math.max(...matched.map((word) => word.timeEndMs!));
      if (segment.timeStartMs !== null) timeStartMs = Math.max(timeStartMs, segment.timeStartMs);
      if (segment.timeEndMs !== null) timeEndMs = Math.min(timeEndMs, segment.timeEndMs);
      if (timeEndMs > timeStartMs) timing = 'aligned';
      else {
        timeStartMs = null;
        timeEndMs = null;
      }
    } else if (
      nonempty.length === 1 &&
      segment.timeStartMs !== null &&
      segment.timeEndMs !== null &&
      segment.timeEndMs > segment.timeStartMs
    ) {
      timeStartMs = segment.timeStartMs;
      timeEndMs = segment.timeEndMs;
      timing = 'segment';
    }
    return {
      id: segment.id + ':cue:' + ordinal,
      clozeText: clozeText.trim(),
      timeStartMs,
      timeEndMs,
      ...(nonempty.length === 1 && segment.playbackStartMs != null && segment.playbackEndMs != null
        ? { playbackStartMs: segment.playbackStartMs, playbackEndMs: segment.playbackEndMs }
        : {}),
      timing,
      hiddenWordCount: hidden ? countClozeWords(segment.text.slice(overlapStart, overlapEnd)) : 0,
    };
  });
}
