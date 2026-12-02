import type {
  NewSegmentInput,
  SourceCleanupEvidence,
  UpdateSegmentInput,
} from '@listening/contracts';
import { hasChinese, splitSourceChinese } from '@listening/contracts';

export interface EnglishRevisionInput<T extends NewSegmentInput = NewSegmentInput> {
  correctedText: string;
  segments: readonly T[];
}

export interface NormalizedEnglishRevisionInput<T extends NewSegmentInput = NewSegmentInput> {
  correctedText: string;
  segments: T[];
  evidence: SourceCleanupEvidence[];
}

type SegmentInput = NewSegmentInput | UpdateSegmentInput;
export interface InheritedRevisionTranslation {
  text: string;
  source?: 'subtitle' | 'model' | 'user';
}
export type InheritedRevisionTranslations = ReadonlyMap<
  number,
  string | InheritedRevisionTranslation
>;

/**
 * Removes Chinese source fragments for English materials before segment IDs are created or
 * updated. Inherited translations are supplied by segment ordinal so autosaved revisions do
 * not mistake an existing translation for an empty one.
 */
export function normalizeEnglishRevisionInput<T extends SegmentInput>(
  language: string,
  input: EnglishRevisionInput<T>,
  inheritedTranslations: InheritedRevisionTranslations = new Map(),
): NormalizedEnglishRevisionInput<T> {
  if (!isEnglishSourceLanguage(language)) {
    return {
      correctedText: input.correctedText,
      segments: [...input.segments],
      evidence: [],
    };
  }

  const entries = input.segments.map((segment, sourceOrdinal) => ({
    segment: { ...segment },
    sourceOrdinal,
  }));
  const chineseOnly: Array<{
    fragment: string;
    sourceOrdinal: number;
    segment: T;
  }> = [];
  const removedSegments = new Set<T>();
  const evidence: SourceCleanupEvidence[] = [];
  let changed = false;

  for (const entry of entries) {
    const segment = entry.segment;
    const candidateEvidence = normalizeSubtitleTranslationCandidate(
      segment,
      entry.sourceOrdinal,
      inheritedTranslations,
    );
    if (candidateEvidence) {
      evidence.push(candidateEvidence);
      changed = true;
    }
    if (segment.metadata || !hasChinese(segment.text)) continue;
    const { english, chinese } = splitSourceChinese(segment.text);
    changed = true;
    if (!english) {
      removedSegments.add(segment);
      chineseOnly.push({
        fragment: chinese || segment.text,
        sourceOrdinal: entry.sourceOrdinal,
        segment,
      });
      continue;
    }

    segment.text = english;
    if (!chinese) continue;
    const translation = currentTranslation(segment, entry.sourceOrdinal, inheritedTranslations);
    if (translation) {
      evidence.push(
        makeEvidence('dropped_existing_translation', chinese, entry.sourceOrdinal, segment),
      );
      continue;
    }
    segment.translation = chinese;
    segment.translationSource = 'subtitle';
    segment.translationNeedsReview = true;
    evidence.push(makeEvidence('moved_to_translation', chinese, entry.sourceOrdinal, segment));
  }

  for (const cue of chineseOnly) {
    const target = findUniqueOverlappingEnglishTarget(cue.segment, entries, inheritedTranslations);
    if (!target) {
      evidence.push(
        makeEvidence('removed_chinese_cue', cue.fragment, cue.sourceOrdinal, cue.segment),
      );
      continue;
    }

    const existingTranslation = currentTranslation(
      target.entry.segment,
      target.entry.sourceOrdinal,
      inheritedTranslations,
    );
    if (existingTranslation) {
      evidence.push(
        makeEvidence(
          'dropped_overlapping_translation',
          cue.fragment,
          cue.sourceOrdinal,
          cue.segment,
          target.entry.sourceOrdinal,
          target.entry.segment,
        ),
      );
      continue;
    }

    target.entry.segment.translation = cue.fragment;
    target.entry.segment.translationSource = 'subtitle';
    target.entry.segment.translationNeedsReview = true;
    evidence.push(
      makeEvidence(
        'moved_to_translation',
        cue.fragment,
        cue.sourceOrdinal,
        cue.segment,
        target.entry.sourceOrdinal,
        target.entry.segment,
      ),
    );
  }

  if (!changed) {
    return {
      correctedText: input.correctedText,
      segments: entries.map(({ segment }) => segment),
      evidence,
    };
  }

  const retained = entries.filter((entry) => !removedSegments.has(entry.segment));
  let offset = 0;
  const segments = retained.map(({ segment }) => {
    const textStartOffset = offset;
    const textEndOffset = textStartOffset + segment.text.length;
    offset = textEndOffset + 1;
    return { ...segment, textStartOffset, textEndOffset };
  });

  return {
    correctedText: segments.map((segment) => segment.text).join('\n'),
    segments,
    evidence,
  };
}

/** Dedupe generated evidence when the same draft is autosaved repeatedly. */
export function mergeSourceCleanupEvidence(
  existing: readonly SourceCleanupEvidence[] | undefined,
  added: readonly SourceCleanupEvidence[],
): SourceCleanupEvidence[] | undefined {
  if (!existing?.length && !added.length) return undefined;
  const merged = new Map<string, SourceCleanupEvidence>();
  for (const item of [...(existing ?? []), ...added]) merged.set(evidenceKey(item), item);
  return [...merged.values()];
}

export function isEnglishSourceLanguage(language: string): boolean {
  const normalized = language.trim().toLowerCase();
  return normalized === 'english' || /^en(?:[-_]|$)/u.test(normalized);
}

function normalizeSubtitleTranslationCandidate<T extends SegmentInput>(
  segment: T,
  ordinal: number,
  inheritedTranslations: InheritedRevisionTranslations,
): SourceCleanupEvidence | undefined {
  if (segment.metadata || segment.translationSource !== 'subtitle' || !segment.translation)
    return undefined;
  const chinese = splitSourceChinese(segment.translation).chinese;
  if (!chinese) return undefined;
  const existing = inheritedTranslation(inheritedTranslations, ordinal);
  if (existing) {
    segment.translation = existing.text;
    segment.translationSource = existing.source ?? 'user';
    delete segment.translationNeedsReview;
    return makeEvidence('dropped_existing_translation', chinese, ordinal, segment);
  }
  segment.translationNeedsReview = true;
  return makeEvidence('moved_to_translation', chinese, ordinal, segment);
}

function findUniqueOverlappingEnglishTarget<T extends SegmentInput>(
  source: T,
  entries: Array<{ segment: T; sourceOrdinal: number }>,
  inheritedTranslations: InheritedRevisionTranslations,
) {
  const sourceStart = source.timeStartMs;
  const sourceEnd = source.timeEndMs;
  if (sourceStart == null || sourceEnd == null) return null;
  const matches = entries.flatMap((entry) => {
    if (entry.segment === source || entry.segment.metadata || !entry.segment.text.trim()) return [];
    const { english } = splitSourceChinese(entry.segment.text);
    if (!english) return [];
    const targetStart = entry.segment.timeStartMs;
    const targetEnd = entry.segment.timeEndMs;
    if (targetStart == null || targetEnd == null) return [];
    const overlap = Math.min(sourceEnd, targetEnd) - Math.max(sourceStart, targetStart);
    return overlap > 0 ? [{ entry, overlap }] : [];
  });
  const greatest = Math.max(0, ...matches.map(({ overlap }) => overlap));
  const best = matches.filter(({ overlap }) => overlap === greatest);
  if (best.length !== 1) return null;
  const match = best[0];
  if (!match) return null;
  return {
    entry: match.entry,
  };
}

function currentTranslation<T extends SegmentInput>(
  segment: T,
  ordinal: number,
  inheritedTranslations: InheritedRevisionTranslations,
): string {
  if (Object.hasOwn(segment, 'translation')) return segment.translation?.trim() ?? '';
  return inheritedTranslation(inheritedTranslations, ordinal)?.text.trim() ?? '';
}

function inheritedTranslation(
  translations: InheritedRevisionTranslations,
  ordinal: number,
): InheritedRevisionTranslation | undefined {
  const value = translations.get(ordinal);
  if (typeof value === 'string') return value ? { text: value } : undefined;
  return value?.text ? value : undefined;
}

function makeEvidence<T extends SegmentInput>(
  action: SourceCleanupEvidence['action'],
  fragment: string,
  sourceOrdinal: number,
  source: T,
  targetOrdinal?: number,
  target?: T,
): SourceCleanupEvidence {
  const sourceId = 'id' in source ? source.id : undefined;
  const targetId = target && 'id' in target ? target.id : undefined;
  return {
    action,
    fragment,
    sourceOrdinal,
    ...(sourceId ? { sourceSegmentId: sourceId } : {}),
    ...(targetOrdinal === undefined ? {} : { targetOrdinal }),
    ...(targetId ? { targetSegmentId: targetId } : {}),
    timeStartMs: source.timeStartMs ?? null,
    timeEndMs: source.timeEndMs ?? null,
  };
}

function evidenceKey(evidence: SourceCleanupEvidence): string {
  return [
    evidence.action,
    evidence.sourceSegmentId ?? evidence.sourceOrdinal,
    evidence.targetSegmentId ?? evidence.targetOrdinal ?? '',
    evidence.fragment,
    evidence.timeStartMs ?? '',
    evidence.timeEndMs ?? '',
  ].join('\u0000');
}
