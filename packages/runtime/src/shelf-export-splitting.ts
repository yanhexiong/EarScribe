import type { ShelfExportOptions } from '@listening/contracts';
import type {
  ExportGroup,
  ExportPart,
  ExportSentence,
  SelectedShelfEntry,
} from './shelf-export-types.js';
import { safeExportName } from './shelf-export-names.js';

export function splitShelfExportGroups(
  groups: readonly ExportGroup[],
  options: ShelfExportOptions,
  selected: readonly SelectedShelfEntry[] = [],
): ExportPart[] {
  const parts: ExportPart[] = [];
  if (options.split.kind === 'daily') {
    const estimatedMinutes = new Map(
      selected.map(({ entry }) => [entry.id, entry.estimatedMinutes]),
    );
    for (const group of groups) appendDailyGroupParts(parts, group, options, estimatedMinutes);
    return parts;
  }
  for (const group of groups) appendGroupParts(parts, group, options);
  return parts;
}

interface UnitSentences {
  entryId: string;
  sentences: ExportSentence[];
}

interface DailySplitState {
  sentences: ExportSentence[];
  estimatedMinutes: number;
}

// Avoid leaving a very short tail on the current day before a long unit.
const minimumDailyRemainderRatio = 0.25;

function appendDailyGroupParts(
  parts: ExportPart[],
  group: ExportGroup,
  options: ShelfExportOptions,
  estimatedMinutes: ReadonlyMap<string, number>,
): void {
  if (options.split.kind !== 'daily') return;
  const units = groupUnits(group.sentences);
  const day: DailySplitState = { sentences: [], estimatedMinutes: 0 };
  const flush = () => {
    if (!day.sentences.length) return;
    parts.push(createDailyPart(parts.length + 1, group, day.sentences, options));
    day.sentences = [];
    day.estimatedMinutes = 0;
  };

  for (const unit of units) {
    const minutes = estimatedMinutes.get(unit.entryId) ?? 0;
    const remaining = Math.max(0, options.split.minutesPerDay - day.estimatedMinutes);
    if (minutes <= remaining) {
      day.sentences.push(...unit.sentences);
      day.estimatedMinutes += minutes;
      continue;
    }
    if (
      day.sentences.length &&
      remaining < options.split.minutesPerDay * minimumDailyRemainderRatio
    )
      flush();
    const availableMinutes = options.split.minutesPerDay - day.estimatedMinutes;
    if (minutes <= availableMinutes) {
      day.sentences.push(...unit.sentences);
      day.estimatedMinutes += minutes;
    } else {
      appendUnitAcrossDays(
        day,
        parts,
        group,
        unit.sentences,
        minutes,
        Math.max(0, availableMinutes),
        options,
      );
    }
  }
  flush();
}

function appendUnitAcrossDays(
  day: DailySplitState,
  parts: ExportPart[],
  group: ExportGroup,
  sentences: ExportSentence[],
  estimatedMinutes: number,
  initialBudgetMinutes: number,
  options: ShelfExportOptions,
): void {
  if (options.split.kind !== 'daily') return;
  const totalAudioMs = sentences.reduce(
    (total, sentence) => total + shelfExportSentenceDuration(sentence),
    0,
  );
  let remaining = [...sentences];
  let availableMinutes = initialBudgetMinutes;
  while (remaining.length) {
    const sourceBudgetMs = dailySourceBudgetMs(totalAudioMs, availableMinutes, estimatedMinutes);
    const chunk = splitAtLimit(remaining, sourceBudgetMs)[0]!;
    const chunkAudioMs = chunk.reduce(
      (total, sentence) => total + shelfExportSentenceDuration(sentence),
      0,
    );
    day.sentences.push(...chunk);
    day.estimatedMinutes += estimatedMinutes * (chunkAudioMs / totalAudioMs);
    remaining = remaining.slice(chunk.length);
    if (remaining.length) {
      parts.push(createDailyPart(parts.length + 1, group, day.sentences, options));
      day.sentences = [];
      day.estimatedMinutes = 0;
      availableMinutes = options.split.minutesPerDay;
    }
  }
}

function groupUnits(sentences: readonly ExportSentence[]): UnitSentences[] {
  const units: UnitSentences[] = [];
  for (const sentence of sentences) {
    const previous = units.at(-1);
    if (previous?.entryId === sentence.entryId) previous.sentences.push(sentence);
    else units.push({ entryId: sentence.entryId, sentences: [sentence] });
  }
  return units;
}

function createDailyPart(
  index: number,
  group: ExportGroup,
  sentences: ExportSentence[],
  options: ShelfExportOptions,
): ExportPart {
  const sourceDurationMs = sentences.reduce(
    (duration, sentence) => duration + shelfExportSentenceDuration(sentence),
    0,
  );
  const sectionPaths = uniqueSectionPaths(sentences);
  const sectionPath = sharedPath(sectionPaths);
  return {
    index,
    title: `第 ${index} 天`,
    sectionPath,
    sectionPaths,
    entryIds: [...new Set(sentences.map((sentence) => sentence.entryId))],
    mode: group.mode,
    sentenceCount: sentences.length,
    translatedCount: sentences.filter((sentence) => sentence.translation).length,
    blankCount: sentences.reduce((count, sentence) => count + sentence.blanks.length, 0),
    sourceDurationMs,
    audioDurationMs: exportedAudioDuration(sentences, sourceDurationMs, options),
    audioFileName: `${String(index).padStart(2, '0')}-${safeExportName(`第 ${index} 天`)}.mp3`,
    sentences,
  };
}

function uniqueSectionPaths(sentences: readonly ExportSentence[]): string[][] {
  const seen = new Set<string>();
  return sentences.flatMap((sentence) => {
    const path = sentence.sectionPath ?? [];
    const key = JSON.stringify(path);
    if (!path.length || seen.has(key)) return [];
    seen.add(key);
    return [[...path]];
  });
}

function sharedPath(paths: readonly string[][]): string[] {
  let length = 0;
  while (
    paths.length &&
    length < paths[0]!.length &&
    paths.every((path) => path[length] === paths[0]![length])
  )
    length++;
  return paths[0]?.slice(0, length) ?? [];
}

function exportedAudioDuration(
  sentences: readonly ExportSentence[],
  sourceDurationMs: number,
  options: ShelfExportOptions,
): number {
  return Math.round(
    (sourceDurationMs / options.audio.speed) * options.audio.repeat +
      sentences.length * options.audio.pauseSeconds * 1000,
  );
}

function appendGroupParts(
  parts: ExportPart[],
  group: ExportGroup,
  options: ShelfExportOptions,
): void {
  const limit =
    options.split.kind === 'duration'
      ? options.split.targetMinutes
      : options.split.kind === 'daily'
        ? null
        : options.split.maxMinutes;
  const total = group.sentences.reduce(
    (duration, sentence) => duration + shelfExportSentenceDuration(sentence),
    0,
  );
  const targetMs = (limit ?? 0) * 60000;
  const lower = targetMs ? Math.max(1, Math.floor(total / targetMs)) : 1;
  const upper = targetMs ? Math.max(1, Math.ceil(total / targetMs)) : 1;
  const count = limit
    ? options.split.kind === 'duration'
      ? Math.abs(total / lower - targetMs) <= Math.abs(total / upper - targetMs)
        ? lower
        : upper
      : upper
    : 1;
  const chunks =
    options.split.kind !== 'duration' && limit
      ? splitAtLimit(group.sentences, limit * 60000)
      : splitEvenly(group.sentences, count, total);
  appendPartRecords(parts, group, chunks, options);
}

function splitAtLimit(sentences: ExportSentence[], maximumMs: number): ExportSentence[][] {
  const chunks: ExportSentence[][] = [];
  let chunk: ExportSentence[] = [];
  let used = 0;
  for (const sentence of sentences) {
    const length = shelfExportSentenceDuration(sentence);
    if (chunk.length && used + length > maximumMs) {
      chunks.push(chunk);
      chunk = [];
      used = 0;
    }
    chunk.push(sentence);
    used += length;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

function splitEvenly(
  sentences: ExportSentence[],
  count: number,
  durationMs: number,
): ExportSentence[][] {
  const chunks: ExportSentence[][] = [];
  let remaining = durationMs;
  let cursor = 0;
  for (let index = 0; index < count && cursor < sentences.length; index++) {
    const target = remaining / (count - index);
    const chunk: ExportSentence[] = [];
    let used = 0;
    while (cursor < sentences.length) {
      const sentence = sentences[cursor]!;
      const next = shelfExportSentenceDuration(sentence);
      if (
        chunk.length &&
        index < count - 1 &&
        Math.abs(used - target) <= Math.abs(used + next - target)
      )
        break;
      chunk.push(sentence);
      used += next;
      cursor++;
    }
    chunks.push(chunk);
    remaining -= used;
  }
  if (cursor < sentences.length) chunks.at(-1)!.push(...sentences.slice(cursor));
  return chunks;
}

function appendPartRecords(
  parts: ExportPart[],
  group: ExportGroup,
  chunks: ExportSentence[][],
  options: ShelfExportOptions,
): void {
  chunks.forEach((sentences, index) => {
    const unitNames = [...new Set(sentences.map((sentence) => sentence.unitTitle))];
    const label =
      options.split.kind === 'duration' && unitNames.length > 1
        ? (group.path.at(-1) ?? `${unitNames[0]}等 ${unitNames.length} 个单元`)
        : group.title;
    const title = label + (chunks.length > 1 ? `（${index + 1}/${chunks.length}）` : '');
    const partIndex = parts.length + 1;
    const sourceDurationMs = sentences.reduce(
      (duration, sentence) => duration + shelfExportSentenceDuration(sentence),
      0,
    );
    parts.push({
      index: partIndex,
      title,
      sectionPath: group.path,
      entryIds: [...new Set(sentences.map((sentence) => sentence.entryId))],
      mode: group.mode,
      sentenceCount: sentences.length,
      translatedCount: sentences.filter((sentence) => sentence.translation).length,
      blankCount: sentences.reduce((count, sentence) => count + sentence.blanks.length, 0),
      sourceDurationMs,
      audioDurationMs: exportedAudioDuration(sentences, sourceDurationMs, options),
      audioFileName: `${String(partIndex).padStart(2, '0')}-${safeExportName(title)}.mp3`,
      sentences,
    });
  });
}

export function shelfExportSentenceDuration(sentence: ExportSentence): number {
  return sentence.segment.timeEndMs! - sentence.segment.timeStartMs!;
}

export function dailySourceBudgetMs(
  totalAudioMs: number,
  minutesPerDay: number,
  unitEstimatedMinutes: number,
): number {
  return Math.max(1, (totalAudioMs * minutesPerDay) / unitEstimatedMinutes);
}
