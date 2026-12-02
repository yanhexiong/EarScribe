import type { Segment } from '@listening/contracts';
import type { EditableTranscriptSegment } from './review-workspace-types';
import type { EditableTranscriptBlank } from './review-workspace-types';
import { remapTextRanges } from '../../lib/remap-text-ranges';

export type ReviewFilter = 'all' | 'pending' | 'low-confidence' | 'problems' | 'confirmed';

export interface ReviewSentence {
  id: string;
  ordinal: number;
  text: string;
  startMs: number | null;
  endMs: number | null;
  excluded: boolean;
  source: Segment;
  translation?: string;
  /** Short tag for where the saved translation came from (字幕文件, AI, 手动…). */
  translationOrigin?: string | null;
  translationNeedsReview?: boolean;
  pendingPersistence?: boolean;
  reviewMessage: string | null;
  reviewState: 'pending' | 'low-confidence' | 'problem' | 'confirmed';
  sourceLabel: string;
  /** The English source text holds Chinese characters (usually a leaked translation). */
  sourceHasChinese?: boolean;
}

export interface ReviewSentenceCounts {
  all: number;
  pending: number;
  lowConfidence: number;
  problems: number;
  confirmed: number;
}

export function countReviewSentences(sentences: readonly ReviewSentence[]): ReviewSentenceCounts {
  return sentences.reduce<ReviewSentenceCounts>(
    (counts, sentence) => {
      if (sentence.excluded || sentence.source.metadata) return counts;
      counts.all += 1;
      if (sentence.reviewState !== 'confirmed') counts.pending += 1;
      if (sentence.reviewState === 'low-confidence') counts.lowConfidence += 1;
      if (sentence.reviewState === 'problem') counts.problems += 1;
      if (sentence.reviewState === 'confirmed') counts.confirmed += 1;
      return counts;
    },
    { all: 0, pending: 0, lowConfidence: 0, problems: 0, confirmed: 0 },
  );
}

export function suggestTranslationSplit(
  translation: string,
  firstSourceText: string,
  secondSourceText: string,
): { first: string; second: string } | null {
  const text = translation.trim();
  const sourceLength = firstSourceText.length + secondSourceText.length;
  if (!text || sourceLength === 0) return null;

  const expectedOffset = (firstSourceText.length / sourceLength) * text.length;
  const punctuation = /[。！？；，、.!?;,]/gu;
  let nearestOffset = -1;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const match of text.matchAll(punctuation)) {
    const offset = match.index + match[0].length;
    const distance = Math.abs(offset - expectedOffset);
    if (distance < nearestDistance) {
      nearestOffset = offset;
      nearestDistance = distance;
    }
  }

  if (nearestOffset < 0 || nearestDistance > Math.max(2, text.length * 0.2)) return null;
  const first = text.slice(0, nearestOffset).trim();
  const second = text.slice(nearestOffset).trim();
  return first && second ? { first, second } : null;
}

export function filterReviewSentences(
  sentences: readonly ReviewSentence[],
  filter: ReviewFilter,
  query: string,
): ReviewSentence[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  return sentences.filter((sentence) => {
    if (sentence.source.metadata) return false;
    if (
      filter === 'pending' &&
      !['pending', 'low-confidence', 'problem'].includes(sentence.reviewState)
    )
      return false;
    if (filter === 'low-confidence' && sentence.reviewState !== 'low-confidence') return false;
    if (filter === 'problems' && sentence.reviewState !== 'problem') return false;
    if (filter === 'confirmed' && sentence.reviewState !== 'confirmed') return false;
    if (!normalizedQuery) return true;
    return (
      sentence.text.toLocaleLowerCase().includes(normalizedQuery) ||
      sentence.translation?.toLocaleLowerCase().includes(normalizedQuery) === true
    );
  });
}

export function previewSentenceReplacement(
  sentences: readonly ReviewSentence[],
  search: string,
  replacement: string,
): Array<{ id: string; ordinal: number; before: string; after: string; occurrences: number }> {
  if (!search) return [];
  return sentences.flatMap((sentence) => {
    if (sentence.source.metadata) return [];
    const occurrences = sentence.text.split(search).length - 1;
    if (!occurrences) return [];
    return [
      {
        id: sentence.id,
        ordinal: sentence.ordinal,
        before: sentence.text,
        after: sentence.text.split(search).join(replacement),
        occurrences,
      },
    ];
  });
}

export function estimateReviewRowHeight(text: string, translation: string, availableWidth: number) {
  const contentWidth = Math.max(200, availableWidth - 300);
  const charactersPerLine = Math.max(24, Math.floor(contentWidth / 7.5));
  const lineCount = Math.max(
    1,
    Math.ceil(text.length / charactersPerLine) + Math.ceil(translation.length / charactersPerLine),
  );
  return 32 + lineCount * 21;
}

export function virtualWindow(
  heights: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscan = 6,
) {
  let visibleStart = 0;
  let topBeforeVisible = 0;
  while (visibleStart < heights.length && topBeforeVisible + heights[visibleStart]! <= scrollTop) {
    topBeforeVisible += heights[visibleStart]!;
    visibleStart += 1;
  }
  let visibleEnd = visibleStart;
  let bottomOfVisible = topBeforeVisible;
  const viewportEnd = scrollTop + viewportHeight;
  while (visibleEnd < heights.length && bottomOfVisible < viewportEnd) {
    bottomOfVisible += heights[visibleEnd]!;
    visibleEnd += 1;
  }
  const start = Math.max(0, visibleStart - overscan);
  const end = Math.min(heights.length, visibleEnd + overscan);
  const top = heights.slice(0, start).reduce((sum, height) => sum + height, 0);
  const bottom = heights.slice(end).reduce((sum, height) => sum + height, 0);
  return { start, end, top, bottom };
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      Boolean(target.closest('input, textarea, select, [role="textbox"]')))
  );
}

export function formatReviewTime(milliseconds: number | null): string {
  if (milliseconds == null || !Number.isFinite(milliseconds)) return '—';
  const totalSeconds = Math.max(0, milliseconds) / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${(totalSeconds % 60).toFixed(2).padStart(5, '0')}`;
}

export function splitOffsetAtTime(
  text: string,
  startMs: number | null,
  endMs: number | null,
  playheadMs: number | null,
): number | null {
  if (text.trim().split(/\s+/u).length < 2) return null;
  const ratio =
    startMs != null && endMs != null && endMs > startMs && playheadMs != null
      ? Math.max(0.1, Math.min(0.9, (playheadMs - startMs) / (endMs - startMs)))
      : 0.5;
  const target = Math.round(text.length * ratio);
  const boundaries = [...text.matchAll(/\s+/gu)]
    .map((match) => match.index ?? -1)
    .filter((index) => index > 0 && index < text.length - 1);
  return boundaries.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0] ?? null;
}

export function splitTranscriptSegment(
  segments: readonly EditableTranscriptSegment[],
  segmentId: string,
  playheadMs: number | null,
  resolvedStartMs?: number | null,
): {
  segments: EditableTranscriptSegment[];
  activeId: string;
  translationSuggestion?: { first: string; second: string };
} | null {
  const index = segments.findIndex((segment) => segment.id === segmentId);
  const current = segments[index];
  if (!current || current.excluded || current.source.metadata) return null;
  const startMs = resolvedStartMs ?? current.startMs;
  const offset = splitOffsetAtTime(current.text, startMs, current.endMs, playheadMs);
  if (offset == null) return null;
  const firstText = current.text.slice(0, offset).trimEnd();
  const secondText = current.text.slice(offset).trimStart();
  const secondOffset = current.text.indexOf(secondText, offset);
  const hasPlayhead =
    playheadMs != null &&
    (startMs == null || playheadMs > startMs) &&
    (current.endMs == null || playheadMs < current.endMs);
  const splitMs = hasPlayhead ? playheadMs : null;
  const nextId = `segment_${crypto.randomUUID()}`;
  const first: EditableTranscriptSegment = {
    ...current,
    text: firstText,
    startMs,
    endMs: splitMs ?? current.endMs,
  };
  const second: EditableTranscriptSegment = {
    ...current,
    id: nextId,
    text: secondText,
    startMs: splitMs ?? startMs,
    source: {
      ...current.source,
      id: nextId,
      ordinal: current.source.ordinal + 1,
      text: secondText,
      textStartOffset: 0,
      textEndOffset: secondText.length,
      timeStartMs: splitMs ?? startMs,
      timeEndMs: current.endMs,
      alignmentStatus: 'needs_review',
    },
    originSegmentId: current.id,
    splitAtOffset: secondOffset,
  };
  const translationSuggestion = current.translationDraft?.trim()
    ? suggestTranslationSplit(current.translationDraft, firstText, secondText)
    : null;
  if (current.translationDraft !== undefined) {
    first.translationDraft = current.translationDraft;
    if (current.translationDraft.trim()) first.translationNeedsReview = false;
    second.translationDraft = '';
    second.translationNeedsReview = Boolean(current.translationDraft.trim());
  }
  return {
    segments: [...segments.slice(0, index), first, second, ...segments.slice(index + 1)],
    activeId: nextId,
    ...(translationSuggestion ? { translationSuggestion } : {}),
  };
}

export function mergeTranscriptSegment(
  segments: readonly EditableTranscriptSegment[],
  segmentId: string,
  direction: 'previous' | 'next',
): { segments: EditableTranscriptSegment[]; activeId: string } | null {
  const index = segments.findIndex((segment) => segment.id === segmentId);
  const active = segments[index];
  const other = segments[index + (direction === 'next' ? 1 : -1)];
  if (
    !active ||
    !other ||
    active.excluded ||
    other.excluded ||
    active.source.metadata ||
    other.source.metadata
  )
    return null;
  const first = direction === 'next' ? active : other;
  const second = direction === 'next' ? other : active;
  const translationNeedsReview =
    (first.translationNeedsReview ?? first.source.translationNeedsReview ?? false) ||
    (second.translationNeedsReview ?? second.source.translationNeedsReview ?? false);
  const merged: EditableTranscriptSegment = {
    ...first,
    text: `${first.text} ${second.text}`,
    startMs: first.startMs,
    endMs: second.endMs ?? first.endMs,
    timingCleared: false,
    mergedSourceIds: [
      ...(first.mergedSourceIds ?? [first.id]),
      ...(second.mergedSourceIds ?? [second.id]),
    ],
    ...(first.translationDraft !== undefined || second.translationDraft !== undefined
      ? {
          translationDraft: `${first.translationDraft ?? ''}${second.translationDraft ?? ''}`,
          translationNeedsReview,
        }
      : translationNeedsReview
        ? { translationNeedsReview: true }
        : {}),
  };
  return {
    segments: [
      ...segments.slice(0, index - (direction === 'previous' ? 1 : 0)),
      merged,
      ...segments.slice(index + (direction === 'next' ? 2 : 1)),
    ],
    activeId: first.id,
  };
}

/**
 * Removes sentences; the first one after the earliest removed sentence (or the last remaining,
 * at the end) becomes active. A transcript keeps at least one sentence.
 */
export function deleteTranscriptSegments(
  segments: readonly EditableTranscriptSegment[],
  segmentIds: readonly string[],
): { segments: EditableTranscriptSegment[]; activeId: string; deleted: number } | null {
  const ids = new Set(segmentIds);
  const first = segments.findIndex((segment) => ids.has(segment.id));
  const remaining = segments.filter((segment) => !ids.has(segment.id));
  if (first < 0 || !remaining.length) return null;
  const following = segments.slice(first).find((segment) => !ids.has(segment.id));
  return {
    segments: remaining,
    activeId: (following ?? remaining.at(-1)!).id,
    deleted: segments.length - remaining.length,
  };
}

/** Ids of the rows between two rows of a list, both included, in list order. */
export function rowRange(order: readonly string[], fromId: string, toId: string): string[] {
  const from = order.indexOf(fromId);
  const to = order.indexOf(toId);
  if (to < 0) return [];
  if (from < 0) return [toId];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export function reconcileTranscriptBlanks(
  previous: readonly EditableTranscriptSegment[],
  next: readonly EditableTranscriptSegment[],
  blanks: readonly EditableTranscriptBlank[],
): { blanks: EditableTranscriptBlank[]; droppedCount: number } {
  const previousById = new Map(previous.map((segment) => [segment.id, segment]));
  const nextById = new Map(next.map((segment) => [segment.id, segment]));
  const reconciled: EditableTranscriptBlank[] = [];
  let droppedCount = 0;

  for (const blank of blanks) {
    const source = previousById.get(blank.segmentId);
    if (!source) {
      droppedCount += 1;
      continue;
    }

    const splitChild = next.find((segment) => segment.originSegmentId === blank.segmentId);
    if (splitChild && !previousById.has(splitChild.id) && splitChild.splitAtOffset != null) {
      if (blank.endOffset <= splitChild.splitAtOffset) {
        reconciled.push(blank);
      } else if (blank.startOffset >= splitChild.splitAtOffset) {
        reconciled.push({
          ...blank,
          segmentId: splitChild.id,
          startOffset: blank.startOffset - splitChild.splitAtOffset,
          endOffset: blank.endOffset - splitChild.splitAtOffset,
        });
      } else droppedCount += 1;
      continue;
    }

    const mergedInto = next.find((segment) => segment.mergedSourceIds?.includes(blank.segmentId));
    const previousLineage = mergedInto && previousById.get(mergedInto.id)?.mergedSourceIds;
    const sameMerge =
      previousLineage &&
      previousLineage.length === mergedInto?.mergedSourceIds?.length &&
      previousLineage.every((id, index) => id === mergedInto?.mergedSourceIds?.[index]);
    if (mergedInto?.mergedSourceIds && !sameMerge) {
      let offset = 0;
      for (const sourceId of mergedInto.mergedSourceIds) {
        if (sourceId === blank.segmentId) break;
        const prior = previousById.get(sourceId);
        if (prior) offset += prior.text.length + 1;
        else {
          const ancestor = previous.find((segment) => segment.mergedSourceIds?.includes(sourceId));
          if (ancestor) offset += ancestor.text.length + 1;
        }
      }
      reconciled.push({
        ...blank,
        segmentId: mergedInto.id,
        startOffset: blank.startOffset + offset,
        endOffset: blank.endOffset + offset,
      });
      continue;
    }

    const same = nextById.get(blank.segmentId);
    const lineage =
      source.mergedSourceIds ?? (source.originSegmentId ? [source.originSegmentId] : []);
    const candidates = next.filter(
      (segment) =>
        lineage.includes(segment.id) || lineage.some((id) => segment.mergedSourceIds?.includes(id)),
    );
    const target = candidates
      .map((segment) => {
        const foundAt = segment.text.indexOf(blank.answer);
        return foundAt < 0 ? null : { segment, foundAt };
      })
      .filter(
        (value): value is { segment: EditableTranscriptSegment; foundAt: number } => value !== null,
      )
      .sort((left, right) => {
        const leftDistance = Math.abs(left.foundAt - blank.startOffset);
        const rightDistance = Math.abs(right.foundAt - blank.startOffset);
        return leftDistance - rightDistance;
      })[0];
    if (
      target &&
      (!same || (source.mergedSourceIds && candidates.some((segment) => segment.id !== source.id)))
    ) {
      reconciled.push({
        ...blank,
        segmentId: target.segment.id,
        startOffset: target.foundAt,
        endOffset: target.foundAt + blank.answer.length,
      });
      continue;
    }

    if (same) {
      if (same.text === source.text) {
        reconciled.push(blank);
      } else {
        const mapped = remapTextRanges(source.text, same.text, [blank]);
        reconciled.push(...mapped);
        if (!mapped.length) droppedCount += 1;
      }
      continue;
    }
    droppedCount += 1;
  }
  return { blanks: reconciled, droppedCount };
}

/** A new timing edit repairs an earlier explicit clear; no-op edits preserve history identity. */
export function patchTranscriptSegment(
  segments: readonly EditableTranscriptSegment[],
  id: string,
  patch: Partial<EditableTranscriptSegment>,
): EditableTranscriptSegment[] {
  const changes =
    ('startMs' in patch || 'endMs' in patch) && patch.timingCleared === undefined
      ? { ...patch, timingCleared: false }
      : patch;
  return segments.map((segment) =>
    segment.id === id &&
    Object.entries(changes).some(([key, value]) => Reflect.get(segment, key) !== value)
      ? { ...segment, ...changes }
      : segment,
  );
}
