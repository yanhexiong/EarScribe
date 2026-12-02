import type { AppState, NewSegmentInput, Segment, UpdateSegmentInput } from '@listening/contracts';
import { DomainError } from './errors.js';
import { inheritTranslations } from './translations.js';

/** Identity and time are supplied by the application; mapping has no IO. */
export function makeRevisionSegments(
  revisionId: string,
  inputs: readonly NewSegmentInput[],
  nextId: () => string,
  now: () => string,
): Segment[] {
  return inputs.map((input, ordinal) => ({
    ...makeSegment(revisionId, input, nextId(), now),
    ordinal,
  }));
}

function makeSegment(
  revisionId: string,
  input: NewSegmentInput,
  id: string,
  now: () => string,
): Segment {
  return {
    id,
    revisionId,
    ordinal: 0,
    text: input.text,
    textStartOffset: input.textStartOffset,
    textEndOffset: input.textEndOffset,
    timeStartMs: input.timeStartMs ?? null,
    timeEndMs: input.timeEndMs ?? null,
    ...(input.playbackStartMs != null && input.playbackEndMs != null
      ? { playbackStartMs: input.playbackStartMs, playbackEndMs: input.playbackEndMs }
      : {}),
    timingCleared: input.timingCleared ?? false,
    ...(input.translationNeedsReview && !input.translation?.trim()
      ? { translationNeedsReview: true }
      : {}),
    alignmentStatus: input.alignmentStatus ?? 'needs_review',
    ...(input.alignmentReview
      ? {
          alignmentReview: {
            ...input.alignmentReview,
            reasons: [...input.alignmentReview.reasons],
          },
        }
      : {}),
    excludedFromExercises: Boolean(input.metadata) || (input.excludedFromExercises ?? false),
    ...(input.metadata ? { metadata: { ...input.metadata, value: input.text } } : {}),
    createdAt: now(),
  };
}

/** Reuses a supplied identity for the same editable revision; new cues keep their client id. */
export function updateRevisionSegments(
  revisionId: string,
  inputs: readonly UpdateSegmentInput[],
  existing: readonly Segment[],
  nextId: () => string,
  now: () => string,
): Segment[] {
  const existingById = new Map(existing.map((segment) => [segment.id, segment]));
  return inputs.map((input, ordinal) => {
    const id = input.id ?? nextId();
    const prepared = makeSegment(revisionId, input, id, now);
    const existingSegment = existingById.get(id);
    const retainsAcousticContext = Boolean(
      existingSegment &&
      input.text === existingSegment.text &&
      (input.timeStartMs === undefined || input.timeStartMs === existingSegment.timeStartMs) &&
      (input.timeEndMs === undefined || input.timeEndMs === existingSegment.timeEndMs),
    );
    if (input.timeStartMs === undefined && existingSegment)
      prepared.timeStartMs = existingSegment.timeStartMs;
    if (input.timeEndMs === undefined && existingSegment)
      prepared.timeEndMs = existingSegment.timeEndMs;
    if (input.playbackStartMs === undefined && retainsAcousticContext && existingSegment)
      prepared.playbackStartMs = existingSegment.playbackStartMs;
    if (input.playbackEndMs === undefined && retainsAcousticContext && existingSegment)
      prepared.playbackEndMs = existingSegment.playbackEndMs;
    if (input.timingCleared === undefined && existingSegment)
      prepared.timingCleared = existingSegment.timingCleared;
    if (input.alignmentStatus === undefined && existingSegment)
      prepared.alignmentStatus = existingSegment.alignmentStatus;
    if (
      input.alignmentReview === undefined &&
      retainsAcousticContext &&
      existingSegment?.alignmentReview
    )
      prepared.alignmentReview = {
        ...existingSegment.alignmentReview,
        reasons: [...existingSegment.alignmentReview.reasons],
      };
    if (input.excludedFromExercises === undefined && existingSegment)
      prepared.excludedFromExercises = existingSegment.excludedFromExercises;
    if (input.metadata === undefined && existingSegment?.metadata)
      prepared.metadata = { ...existingSegment.metadata, value: input.text };
    if (input.translationNeedsReview === true) prepared.translationNeedsReview = true;
    else if (input.translationNeedsReview === false) delete prepared.translationNeedsReview;
    else if (existingSegment?.translationNeedsReview) prepared.translationNeedsReview = true;
    return {
      ...prepared,
      ordinal,
      createdAt: existingSegment?.createdAt ?? prepared.createdAt,
    };
  });
}

/** Explicit editor drafts belong to the new text and are committed with its segment IDs. */
export function inheritRevisionTranslations(
  state: AppState,
  oldSegments: readonly Segment[],
  newSegments: readonly Segment[],
  inputs: readonly NewSegmentInput[],
  now: string,
  preserveStableIds = false,
) {
  if (preserveStableIds) {
    inheritStableRevisionTranslations(state, oldSegments, newSegments, now);
  } else {
    inheritTranslations(state, oldSegments, newSegments, now);
  }
  const drafts = inputs.flatMap((input, index) => {
    if (input.translation === undefined) return [];
    if (typeof input.translation !== 'string' || input.translation.length > 20_000)
      throw new DomainError('validation_error', '句子译文须为不超过 20000 字符的文字。');
    const segment = newSegments[index];
    if (!segment) throw new DomainError('validation_error', '译文与新文稿句子数量不一致。');
    const source = input.translationSource ?? 'user';
    const origin =
      input.translationOrigin ?? (source === 'user' ? { kind: 'user' as const } : undefined);
    return [{ segment, text: input.translation.trim(), source, origin }];
  });
  const storedBySegmentId = new Map(
    (state.translations ?? []).map((translation) => [translation.segmentId, translation]),
  );
  const changedDrafts = preserveStableIds
    ? drafts.filter(({ segment, text }) => storedBySegmentId.get(segment.id)?.text !== text)
    : drafts;
  const replacedIds = new Set(changedDrafts.map(({ segment }) => segment.id));
  state.translations = (state.translations ?? []).filter(
    (item) => !replacedIds.has(item.segmentId),
  );
  for (const { segment, text, source, origin } of changedDrafts)
    if (text)
      state.translations.push({
        revisionId: segment.revisionId,
        segmentId: segment.id,
        text,
        source,
        ...(origin ? { origin } : {}),
        version: preserveStableIds ? (storedBySegmentId.get(segment.id)?.version ?? 0) + 1 : 1,
        updatedAt: now,
      });
  const newSegmentIds = new Set(newSegments.map((segment) => segment.id));
  if (!preserveStableIds) {
    const translatedSegmentIds = new Set(
      (state.translations ?? [])
        .filter(
          (translation) => newSegmentIds.has(translation.segmentId) && translation.text.trim(),
        )
        .map((translation) => translation.segmentId),
    );
    for (const [index, segment] of newSegments.entries()) {
      const input = inputs[index];
      const movedTranslationNeedsReview =
        input?.translation !== undefined &&
        input.translationSource === 'subtitle' &&
        input.translationNeedsReview === true;
      if (movedTranslationNeedsReview) segment.translationNeedsReview = true;
      else if (translatedSegmentIds.has(segment.id)) delete segment.translationNeedsReview;
    }
  } else {
    for (const [index, input] of inputs.entries()) {
      const segment = newSegments[index];
      if (!segment) continue;

      if (input.translationNeedsReview === true) segment.translationNeedsReview = true;
      else if (input.translationNeedsReview === false) delete segment.translationNeedsReview;

      if (input.translation === undefined) continue;
      if (input.translation.trim()) {
        if (input.translationNeedsReview !== true) delete segment.translationNeedsReview;
      } else {
        segment.translationNeedsReview = true;
      }
    }
  }
}

function inheritStableRevisionTranslations(
  state: AppState,
  oldSegments: readonly Segment[],
  newSegments: readonly Segment[],
  now: string,
) {
  const oldIds = new Set(oldSegments.map((segment) => segment.id));
  const oldById = new Map(oldSegments.map((segment) => [segment.id, segment]));
  const oldByText = new Map<string, Segment[]>();
  const previousById = new Map(
    (state.translations ?? [])
      .filter((translation) => oldIds.has(translation.segmentId))
      .map((translation) => [translation.segmentId, translation]),
  );
  for (const segment of oldSegments) {
    const pool = oldByText.get(segment.text) ?? [];
    pool.push(segment);
    oldByText.set(segment.text, pool);
  }

  const nextIds = new Set(newSegments.map((segment) => segment.id));
  const translations = (state.translations ?? []).filter(
    (translation) => !oldIds.has(translation.segmentId),
  );
  const inheritedFromText = new Set<string>();
  const retainedIds = new Set([...oldIds].filter((id) => nextIds.has(id)));
  for (const segment of newSegments) {
    const previous = previousById.get(segment.id);
    const previousSegment = oldById.get(segment.id);
    if (previous && previousSegment) {
      translations.push(previous);
      inheritedFromText.add(previous.segmentId);
      if (previousSegment.text !== segment.text) segment.translationNeedsReview = true;
      continue;
    }
    if (retainedIds.has(segment.id)) continue;
    const source = oldByText
      .get(segment.text)
      ?.find((item) => !retainedIds.has(item.id) && !inheritedFromText.has(item.id));
    const inherited = source && previousById.get(source.id);
    if (!inherited) continue;
    translations.push({
      ...inherited,
      segmentId: segment.id,
      revisionId: segment.revisionId,
      version: 1,
      updatedAt: now,
    });
    inheritedFromText.add(source.id);
  }
  state.translations = translations;
}
