import type {
  AppState,
  MaterialRevision,
  Segment,
  TranslationImportCue,
  TranslationImportMapping,
  TranslationImportOverwrite,
  TranslationImportTaskOutput,
  TranslationOrigin,
} from '@listening/contracts';
import { splitSourceChinese } from '@listening/contracts';
import { DomainError } from './errors.js';

/** Assign each timed Chinese cue to its greatest-overlap sentence; ties go to earlier ordinal. */
export function mapTranslationCues(
  segments: readonly Segment[],
  cues: readonly TranslationImportCue[],
): TranslationImportMapping {
  const targets = segments.filter(
    (segment) =>
      !segment.metadata &&
      !segment.excludedFromExercises &&
      segment.timeStartMs !== null &&
      segment.timeEndMs !== null &&
      segment.timeEndMs > segment.timeStartMs,
  );
  const grouped = new Map<string, Array<{ text: string; at: number; cueIndex: number }>>();
  const unmatchedCues: TranslationImportCue[] = [];
  cues.forEach((cue, cueIndex) => {
    const chinese = splitSourceChinese(cue.text).chinese.trim();
    if (!chinese) return;
    const target = bestCueTarget(targets, cue);
    if (!target) {
      unmatchedCues.push({ ...cue, text: chinese });
      return;
    }
    const values = grouped.get(target.id) ?? [];
    values.push({ text: chinese, at: cue.timeStartMs!, cueIndex });
    grouped.set(target.id, values);
  });
  const assignments = [...grouped].map(([segmentId, values]) => ({
    segmentId,
    text: values
      .sort((left, right) => left.at - right.at || left.cueIndex - right.cueIndex)
      .map((item) => item.text)
      .join(''),
  }));
  return {
    assignments,
    unmatchedCues,
    noCueSegmentIds: targets.filter((segment) => !grouped.has(segment.id)).map(({ id }) => id),
  };
}

function bestCueTarget(
  segments: readonly Segment[],
  cue: TranslationImportCue,
): Segment | undefined {
  if (
    cue.timeStartMs === null ||
    cue.timeEndMs === null ||
    !Number.isFinite(cue.timeStartMs) ||
    !Number.isFinite(cue.timeEndMs) ||
    cue.timeEndMs <= cue.timeStartMs
  )
    return undefined;
  let best: Segment | undefined;
  let overlap = 0;
  for (const segment of segments) {
    const value =
      Math.min(cue.timeEndMs, segment.timeEndMs!) - Math.max(cue.timeStartMs, segment.timeStartMs!);
    if (value > overlap || (value === overlap && value > 0 && segment.ordinal < best!.ordinal)) {
      overlap = value;
      best = segment;
    }
  }
  return best;
}

/** Applies an import atomically to an existing revision without changing its revision version. */
export function applyTranslationImport(
  state: AppState,
  revision: MaterialRevision,
  cues: readonly TranslationImportCue[],
  overwrite: TranslationImportOverwrite,
  origin: TranslationOrigin,
  expectedVersions: Readonly<Record<string, number | null>> | undefined,
  now: string,
): TranslationImportTaskOutput {
  const segments = state.segments.filter((segment) => segment.revisionId === revision.id);
  const mapping = mapTranslationCues(segments, cues);
  const segmentsById = new Map(segments.map((segment) => [segment.id, segment]));
  const existing = new Map(
    (state.translations ?? [])
      .filter((item) => item.revisionId === revision.id)
      .map((item) => [item.segmentId, item]),
  );
  let filledCount = 0;
  let replacedCount = 0;
  let keptCount = 0;
  let conflictCount = 0;
  for (const assignment of mapping.assignments) {
    const previous = existing.get(assignment.segmentId);
    if (
      expectedVersions &&
      Object.hasOwn(expectedVersions, assignment.segmentId) &&
      (previous?.version ?? null) !== expectedVersions[assignment.segmentId]
    ) {
      conflictCount += 1;
      continue;
    }
    if (previous && !mayOverwrite(previous.source, overwrite)) {
      keptCount += 1;
      continue;
    }
    const segment = segmentsById.get(assignment.segmentId);
    if (!segment) continue;
    const next = {
      revisionId: revision.id,
      segmentId: segment.id,
      text: assignment.text,
      source: 'subtitle' as const,
      origin,
      version: (previous?.version ?? 0) + 1,
      updatedAt: now,
    };
    if (
      previous &&
      previous.text === next.text &&
      previous.source === next.source &&
      sameOrigin(previous.origin, next.origin)
    ) {
      segment.translationNeedsReview = true;
      continue;
    }
    const translations = (state.translations ??= []);
    if (previous) {
      translations[translations.indexOf(previous)] = next;
      replacedCount += 1;
    } else {
      translations.push(next);
      filledCount += 1;
    }
    segment.translationNeedsReview = true;
  }
  return {
    revisionId: revision.id,
    filledCount,
    replacedCount,
    keptCount,
    conflictCount,
    noCueCount: mapping.noCueSegmentIds.length,
    unmatchedCues: mapping.unmatchedCues,
  };
}

function sameOrigin(left: TranslationOrigin | null | undefined, right: TranslationOrigin): boolean {
  if (!left) return false;
  if (left.kind !== right.kind) return false;
  if (left.kind === 'subtitle_file' && right.kind === 'subtitle_file')
    return left.fileName === right.fileName;
  if (left.kind === 'caption_track' && right.kind === 'caption_track')
    return left.trackLanguage === right.trackLanguage;
  if (left.kind === 'model' && right.kind === 'model') return left.model === right.model;
  return (
    (left.kind === 'ocr' && right.kind === 'ocr') || (left.kind === 'user' && right.kind === 'user')
  );
}

function mayOverwrite(
  source: 'subtitle' | 'model' | 'user',
  overwrite: TranslationImportOverwrite,
): boolean {
  if (overwrite === 'replace_all') return true;
  if (overwrite === 'replace_subtitle_and_model') return source !== 'user';
  return false;
}

/** Checks the destination still matches the versions observed before slow acquisition began. */
export function assertTranslationImportRevisionVersion(
  expectedRevisionVersion: number | undefined,
  revision: MaterialRevision,
): void {
  if (expectedRevisionVersion === undefined || revision.version === expectedRevisionVersion) return;
  throw new DomainError('conflict', '原文版本已变化，译文没有覆盖新修订。', {
    revisionId: revision.id,
    expectedVersion: expectedRevisionVersion,
    currentVersion: revision.version,
  });
}
