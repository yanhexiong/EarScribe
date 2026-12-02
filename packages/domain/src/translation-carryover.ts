import type {
  AppState,
  NewSegmentInput,
  Segment,
  TranslationCarryoverSummary,
} from '@listening/contracts';
import { inheritRevisionTranslations } from './revision-segments.js';

type TranslationRow = NonNullable<AppState['translations']>[number];

/** Carry source-layer translations by timed overlap for ASR, subtitle, and OCR revisions. */
export function carryTimedTranslations(
  state: AppState,
  parentSegments: readonly Segment[],
  nextSegments: readonly Segment[],
  inputs: readonly NewSegmentInput[],
  now: string,
  keepTranslations = true,
): TranslationCarryoverSummary {
  const parentIds = new Set(parentSegments.map((segment) => segment.id));
  const prior = (state.translations ?? []).filter((translation) =>
    parentIds.has(translation.segmentId),
  );
  if (!keepTranslations || parentSegments.length === 0) {
    saveExplicitTranslations(state, nextSegments, inputs, now);
    return { carriedCount: 0, droppedCount: keepTranslations ? 0 : prior.length };
  }

  const parentById = new Map(parentSegments.map((segment) => [segment.id, segment]));
  const assignments = new Map<number, TranslationRow[]>();
  const usedIds = new Set<string>();
  for (const translation of prior) {
    const source = parentById.get(translation.segmentId);
    if (!source) continue;
    const targetIndex = bestOverlapTarget(source, nextSegments);
    if (targetIndex === undefined) continue;
    const targetInput = inputs[targetIndex];
    if (hasExplicitNonSubtitleTranslation(targetInput)) continue;
    if (translation.source === 'model' && nextSegments[targetIndex]?.text !== source.text) continue;
    const rows = assignments.get(targetIndex) ?? [];
    rows.push(translation);
    assignments.set(targetIndex, rows);
  }

  // Keep immutable parent rows attached to the original revision.
  const nextTranslations = [...(state.translations ?? [])];
  const retainedTranslationTargetIds = new Set<string>();
  const needsReviewTargetIds = new Set<string>();
  let carriedCount = 0;
  for (const [targetIndex, rows] of assignments) {
    const target = nextSegments[targetIndex];
    if (!target) continue;
    const sourceRows = preferredRows(rows);
    if (sourceRows.length === 0) continue;
    const ordered = sourceRows.sort((left, right) => {
      const leftStart = parentById.get(left.segmentId)?.timeStartMs ?? 0;
      const rightStart = parentById.get(right.segmentId)?.timeStartMs ?? 0;
      return leftStart - rightStart || left.segmentId.localeCompare(right.segmentId);
    });
    for (const sourceRow of ordered) usedIds.add(sourceRow.segmentId);
    const first = ordered[0]!;
    const userTranslation = ordered.find((row) => row.source === 'user');
    const source = userTranslation
      ? 'user'
      : ordered.some((row) => row.source === 'subtitle')
        ? 'subtitle'
        : 'model';
    const origin = userTranslation
      ? (userTranslation.origin ?? { kind: 'user' as const })
      : first.origin;
    nextTranslations.push({
      revisionId: target.revisionId,
      segmentId: target.id,
      text: ordered.map((row) => row.text).join(''),
      source,
      ...(origin ? { origin } : source === 'user' ? { origin: { kind: 'user' as const } } : {}),
      version: 1,
      updatedAt: now,
    });
    carriedCount += 1;
    retainedTranslationTargetIds.add(target.id);
    const needsReview = ordered.some((row) => {
      const source = parentById.get(row.segmentId);
      if (source?.translationNeedsReview) return true;
      if (row.source === 'model') return false;
      return Boolean(
        source &&
        (source.text !== target.text ||
          source.timeStartMs !== target.timeStartMs ||
          source.timeEndMs !== target.timeEndMs),
      );
    });
    if (needsReview) needsReviewTargetIds.add(target.id);
  }
  state.translations = nextTranslations;
  const filteredInputs = inputs.map((input, index) => {
    const target = nextSegments[index];
    if (
      !target ||
      !retainedTranslationTargetIds.has(target.id) ||
      input.translationSource !== 'subtitle'
    )
      return input;
    return { ...input, translation: undefined, translationNeedsReview: undefined };
  });
  saveExplicitTranslations(state, nextSegments, filteredInputs, now);
  for (const segment of nextSegments)
    if (needsReviewTargetIds.has(segment.id)) segment.translationNeedsReview = true;
  return { carriedCount, droppedCount: prior.length - usedIds.size };
}

function saveExplicitTranslations(
  state: AppState,
  segments: readonly Segment[],
  inputs: readonly NewSegmentInput[],
  now: string,
): void {
  inheritRevisionTranslations(state, [], segments, inputs, now);
}

function bestOverlapTarget(source: Segment, candidates: readonly Segment[]): number | undefined {
  if (
    source.timeStartMs === null ||
    source.timeEndMs === null ||
    source.timeEndMs <= source.timeStartMs
  )
    return undefined;
  let bestIndex: number | undefined;
  let bestOverlap = 0;
  for (const [index, target] of candidates.entries()) {
    if (
      target.metadata ||
      target.excludedFromExercises ||
      target.timeStartMs === null ||
      target.timeEndMs === null ||
      target.timeEndMs <= target.timeStartMs
    )
      continue;
    const overlap =
      Math.min(source.timeEndMs, target.timeEndMs) -
      Math.max(source.timeStartMs, target.timeStartMs);
    if (
      overlap > bestOverlap ||
      (overlap > 0 && overlap === bestOverlap && bestIndex !== undefined && index < bestIndex)
    ) {
      bestIndex = index;
      bestOverlap = overlap;
    }
  }
  return bestIndex;
}

function preferredRows(rows: readonly TranslationRow[]): TranslationRow[] {
  if (rows.some((row) => row.source === 'user' || row.source === 'subtitle'))
    return rows.filter((row) => row.source === 'user' || row.source === 'subtitle');
  return rows.filter((row) => row.source === 'model');
}

function hasExplicitNonSubtitleTranslation(input: NewSegmentInput | undefined): boolean {
  return Boolean(
    input &&
    Object.hasOwn(input, 'translation') &&
    input.translation?.trim() &&
    input.translationSource !== 'subtitle',
  );
}

/** Counts exact-text carryover for editor revisions, which keep the FE-54 matching rule. */
export function countExactTranslationCarryover(
  state: AppState,
  parentSegments: readonly Segment[],
  nextSegments: readonly Segment[],
): TranslationCarryoverSummary {
  const queues = new Map<string, boolean[]>();
  let sourceCount = 0;
  for (const segment of parentSegments) {
    const row = state.translations?.find((item) => item.segmentId === segment.id);
    if (!row?.text.trim()) continue;
    sourceCount += 1;
    const queue = queues.get(segment.text) ?? [];
    queue.push(true);
    queues.set(segment.text, queue);
  }
  let carriedCount = 0;
  for (const segment of nextSegments) {
    const queue = queues.get(segment.text);
    if (queue?.shift()) carriedCount += 1;
  }
  return { carriedCount, droppedCount: sourceCount - carriedCount };
}
