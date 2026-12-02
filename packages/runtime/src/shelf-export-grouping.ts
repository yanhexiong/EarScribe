import type { AppState, Segment, ShelfEntryView, ShelfExportOptions } from '@listening/contracts';
import type {
  ShelfExportGrouping,
  ShelfExportSelection,
  ExportSentence,
  ExportGroup,
} from './shelf-export-types.js';

export function groupShelfExportSentences(
  state: AppState,
  options: ShelfExportOptions,
  selection: ShelfExportSelection,
): ShelfExportGrouping {
  const skipped: ShelfExportGrouping['skipped'] = [];
  const groups: ExportGroup[] = [];
  const withAudio = options.audio.enabled !== false;

  for (const { entry, path } of selection.selected) {
    const revision = state.materialRevisions.find(
      (item) => item.id === entry.materialRevisionId && item.status === 'ready',
    );
    const material = state.materials.find(
      (item) => item.id === revision?.materialId && !item.archivedAt,
    );
    if (
      !revision ||
      !material ||
      entry.availability === 'unavailable' ||
      (withAudio && !material.mediaId)
    ) {
      skipped.push({
        entryId: entry.id,
        title: entry.title,
        reason: '单元没有可用的已发布文稿或音频',
      });
      continue;
    }
    const exercise = state.exerciseVersions.find(
      (item) =>
        item.id === entry.exerciseVersionId &&
        item.status === 'ready' &&
        item.materialRevisionId === revision.id,
    );
    const mode: 'cloze' | 'sentence' =
      options.mode === 'sentence' || (!exercise && options.missingExercise === 'sentence')
        ? 'sentence'
        : 'cloze';
    if (mode === 'cloze' && !exercise) {
      skipped.push({
        entryId: entry.id,
        title: entry.title,
        reason: '单元没有固定的已发布挖空练习',
      });
      continue;
    }
    const source = orderedSourceSegments(
      state.segments,
      revision.id,
      mode,
      exercise?.segmentIds ?? [],
    );
    if (!source.length || (withAudio && !hasValidSource(source, material.durationMs))) {
      skipped.push({
        entryId: entry.id,
        title: entry.title,
        reason: withAudio ? '单元的句子音频范围不完整' : '单元没有可导出的文稿句子',
      });
      continue;
    }
    const section = splitSection(path, selection.rootDepth, options);
    const key = splitKey(entry.id, section, options);
    const sentences = source.map((segment) =>
      makeExportSentence(
        state,
        segment,
        entry,
        material.mediaId ?? '',
        revision.id,
        mode,
        exercise?.id,
        path.map((section) => section.title),
      ),
    );
    appendGroup(groups, key, section, entry.title, path, sentences, mode, options);
  }

  return { groups, skipped };
}

function orderedSourceSegments(
  segments: readonly Segment[],
  revisionId: string,
  mode: 'cloze' | 'sentence',
  exerciseSegmentIds: readonly string[],
): Segment[] {
  return segments
    .filter(
      (segment) =>
        segment.revisionId === revisionId &&
        !segment.metadata &&
        !segment.excludedFromExercises &&
        (mode !== 'cloze' || exerciseSegmentIds.includes(segment.id)),
    )
    .sort((left, right) => left.ordinal - right.ordinal);
}

function hasValidSource(segments: readonly Segment[], durationMs: number | null): boolean {
  return (
    segments.length > 0 &&
    !segments.some(
      (segment) =>
        segment.timeStartMs === null ||
        segment.timeEndMs === null ||
        segment.timeEndMs <= segment.timeStartMs ||
        segment.timeEndMs > durationMs!,
    )
  );
}

function splitSection(
  path: readonly ShelfEntryView[],
  rootDepth: number,
  options: ShelfExportOptions,
): ShelfEntryView | undefined {
  if (options.split.kind === 'section')
    return options.split.level === 'deepest'
      ? path.at(-1)
      : path[rootDepth + options.split.level - 1];
  if (
    (options.split.kind === 'duration' || options.split.kind === 'daily') &&
    !options.split.crossSections
  )
    return path.at(-1);
  return undefined;
}

function splitKey(
  entryId: string,
  section: ShelfEntryView | undefined,
  options: ShelfExportOptions,
): string {
  if (options.split.kind === 'unit') return entryId;
  if (options.split.kind === 'section') return section?.id ?? entryId;
  return options.split.crossSections ? 'all' : (section?.id ?? entryId);
}

function makeExportSentence(
  state: AppState,
  segment: Segment,
  entry: ShelfEntryView,
  mediaId: string,
  revisionId: string,
  mode: 'cloze' | 'sentence',
  exerciseVersionId: string | undefined,
  sectionPath: string[],
): ExportSentence {
  return {
    segment,
    mediaId,
    entryId: entry.id,
    sectionPath,
    unitTitle: entry.title,
    translation:
      state.translations?.find(
        (item) => item.revisionId === revisionId && item.segmentId === segment.id,
      )?.text ?? null,
    blanks:
      mode === 'cloze'
        ? state.blanks
            .filter(
              (blank) =>
                blank.exerciseVersionId === exerciseVersionId && blank.segmentId === segment.id,
            )
            .sort((left, right) => left.startOffset - right.startOffset)
        : [],
    mode,
  };
}

function appendGroup(
  groups: ExportGroup[],
  key: string,
  section: ShelfEntryView | undefined,
  entryTitle: string,
  path: readonly ShelfEntryView[],
  sentences: ExportSentence[],
  mode: 'cloze' | 'sentence',
  options: ShelfExportOptions,
): void {
  const title = section?.title ?? entryTitle;
  const sectionPath =
    options.split.kind === 'section' && section
      ? path.slice(0, path.indexOf(section) + 1).map((item) => item.title)
      : path.map((section) => section.title);
  let group = groups.at(-1);
  if (!group || group.key !== key) {
    group = { key, title, path: sectionPath, mode, sentences: [] };
    groups.push(group);
  }
  let sharedDepth = 0;
  while (sharedDepth < group.path.length && group.path[sharedDepth] === sectionPath[sharedDepth])
    sharedDepth++;
  group.path = group.path.slice(0, sharedDepth);
  if (mode === 'cloze') group.mode = 'cloze';
  group.sentences.push(...sentences);
}
