import type {
  AppState,
  Segment,
  SegmentTranslation,
  TranslationSource,
  TranslationOrigin,
} from '@listening/contracts';
import { DomainError } from './errors.js';

export function translationSegments(state: AppState, revisionId: string): Segment[] {
  const revision = state.materialRevisions.find((r) => r.id === revisionId);
  const material = state.materials.find((m) => m.id === revision?.materialId && !m.archivedAt);
  if (!revision || !material) throw new DomainError('not_found', '文稿修订不存在', { revisionId });
  return state.segments
    .filter((s) => s.revisionId === revisionId)
    .sort((a, b) => a.ordinal - b.ordinal);
}

export function saveTranslation(
  state: AppState,
  revisionId: string,
  segmentId: string,
  text: string,
  source: TranslationSource,
  expectedVersion: number | null,
  now: string,
  origin?: TranslationOrigin,
): SegmentTranslation | { deleted: true } {
  const segment = translationSegments(state, revisionId).find((item) => item.id === segmentId);
  if (!segment) throw new DomainError('not_found', '句子不属于此修订', { revisionId, segmentId });
  const items = (state.translations ??= []);
  const previous = items.find((t) => t.revisionId === revisionId && t.segmentId === segmentId);
  if ((previous?.version ?? null) !== expectedVersion)
    throw new DomainError('conflict', '译文已被修改，请刷新后重试', { revisionId, segmentId });
  const value = text.trim();
  if (!value) {
    state.translations = items.filter((t) => t !== previous);
    return { deleted: true };
  }
  const next = {
    revisionId,
    segmentId,
    text: value,
    source,
    ...(origin ? { origin } : source === 'user' ? { origin: { kind: 'user' as const } } : {}),
    version: (previous?.version ?? 0) + 1,
    updatedAt: now,
  };
  if (previous) items[items.indexOf(previous)] = next;
  else items.push(next);
  delete segment.translationNeedsReview;
  return next;
}

/** Exact text and occurrence order, not fuzzy matching: changed sentences lose their translation. */
export function inheritTranslations(
  state: AppState,
  oldSegments: readonly Segment[],
  newSegments: readonly Segment[],
  now: string,
) {
  const pools = new Map<string, Array<SegmentTranslation | undefined>>();
  for (const segment of oldSegments) {
    const list = pools.get(segment.text) ?? [];
    list.push(
      state.translations?.find(
        (t) => t.revisionId === segment.revisionId && t.segmentId === segment.id,
      ),
    );
    pools.set(segment.text, list);
  }
  const inherited = newSegments.flatMap((s) => {
    const previous = pools.get(s.text)?.shift();
    return previous
      ? [{ ...previous, segmentId: s.id, revisionId: s.revisionId, version: 1, updatedAt: now }]
      : [];
  });
  const replaced = new Set(
    oldSegments
      .filter((s) => newSegments.some((n) => n.revisionId === s.revisionId))
      .map((s) => s.id),
  );
  state.translations = [
    ...(state.translations ?? []).filter((t) => !replaced.has(t.segmentId)),
    ...inherited,
  ];
}
