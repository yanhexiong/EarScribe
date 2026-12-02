import { expect, it } from 'vitest';
import type { ShelfExportOptions } from '@listening/contracts';
import type { ExportGroup, ExportSentence, SelectedShelfEntry } from './shelf-export-types.js';
import { splitShelfExportGroups } from './shelf-export-splitting.js';

it('fills the remaining daily budget before continuing a long unit across later days', () => {
  const short = unit('unit-c', 'C', ['Chapter C'], 1, 1_000);
  const long = unit('unit-a', 'A', ['Chapter A'], 55, 3_300_000);
  const following = unit('unit-b', 'B', ['Chapter B'], 2, 120_000);
  const parts = split([short, long, following], 20);

  expect(parts.map((part) => part.title)).toEqual(['第 1 天', '第 2 天', '第 3 天']);
  expect(parts[0]!.entryIds).toEqual(['unit-c', 'unit-a']);
  expect(parts[0]!.sentenceCount).toBe(20);
  const firstDayEstimate =
    1 +
    (parts[0]!.sentences.filter((sentence) => sentence.entryId === 'unit-a').length /
      long.sentences.length) *
      55;
  expect(firstDayEstimate).toBeCloseTo(20, 6);
  expect(parts[1]!.entryIds).toEqual(['unit-a']);
  expect(parts[2]!.entryIds).toEqual(['unit-a', 'unit-b']);
  expect(parts.flatMap((part) => part.sentences.map((sentence) => sentence.segment.id))).toEqual(
    [...short.sentences, ...long.sentences, ...following.sentences].map(
      (sentence) => sentence.segment.id,
    ),
  );
});

it('starts the next unit on a fresh day when the remainder is below one quarter', () => {
  const first = unit('unit-first', 'First', ['Chapter 1'], 16, 960_000);
  const long = unit('unit-long', 'Long', ['Chapter 2'], 55, 3_300_000);
  const parts = split([first, long], 20);

  expect(parts[0]!.entryIds).toEqual(['unit-first']);
  expect(parts[0]!.sentenceCount).toBe(16);
  expect(parts[1]!.entryIds).toEqual(['unit-long']);
  expect(parts[1]!.sentenceCount).toBe(20);
});

it('uses an inclusive quarter-day remainder to begin the next unit in the current day', () => {
  const first = unit('unit-first', 'First', ['Chapter 1'], 15, 900_000);
  const next = unit('unit-next', 'Next', ['Chapter 2'], 8, 480_000);
  const parts = split([first, next], 20);

  expect(parts).toHaveLength(2);
  expect(parts[0]!.entryIds).toEqual(['unit-first', 'unit-next']);
  expect(parts[0]!.sentenceCount).toBe(20);
  expect(parts[0]!.sourceDurationMs / 60000).toBeCloseTo(20, 1);
  expect(parts[1]!.entryIds).toEqual(['unit-next']);
  expect(parts[1]!.sentenceCount).toBe(3);
});

it('starts a new day at a chapter boundary when crossSections is false', () => {
  const first = unit('unit-first', 'First', ['Chapter 1'], 1, 60_000);
  const next = unit('unit-next', 'Next', ['Chapter 2'], 1, 60_000);
  const parts = split([first, next], 20, false);

  expect(parts.map((part) => part.entryIds)).toEqual([['unit-first'], ['unit-next']]);
  expect(parts.map((part) => part.sectionPaths)).toEqual([[['Chapter 1']], [['Chapter 2']]]);
});

it('keeps unit splitting independent of the daily packing rule', () => {
  const first = unit('unit-first', 'First', ['Chapter 1'], 1, 60_000);
  const next = unit('unit-next', 'Next', ['Chapter 2'], 1, 60_000);
  const groups = [group([first]), group([next])];
  const parts = splitShelfExportGroups(groups, options(20, true, 'unit'), selected([first, next]));

  expect(parts).toHaveLength(2);
  expect(parts.flatMap((part) => part.entryIds)).toEqual(['unit-first', 'unit-next']);
});

function split(units: UnitFixture[], minutesPerDay: number, crossSections = true) {
  const selectedEntries = selected(units);
  const groups = crossSections ? [group(units)] : units.map((item) => group([item]));
  return splitShelfExportGroups(groups, options(minutesPerDay, crossSections), selectedEntries);
}

interface UnitFixture {
  entry: SelectedShelfEntry['entry'];
  sentences: ExportSentence[];
}

function unit(
  id: string,
  title: string,
  sectionPath: string[],
  estimatedMinutes: number,
  durationMs: number,
): UnitFixture {
  const entry = {
    id,
    shelfId: 'shelf',
    parentId: null,
    position: 0,
    title,
    kind: 'unit' as const,
    materialRevisionId: 'revision',
    exerciseVersionId: null,
    createdAt: '2026-11-02T00:00:00Z',
    materialId: 'material',
    estimatedMinutes,
    availability: 'ready' as const,
    completed: false,
    activeSessionId: null,
  };
  const sentenceCount = Math.max(1, Math.ceil(durationMs / 60_000));
  const sentenceDurationMs = durationMs / sentenceCount;
  return {
    entry,
    sentences: Array.from({ length: sentenceCount }, (_, index) => ({
      segment: {
        id: `${id}-${index + 1}`,
        revisionId: 'revision',
        ordinal: index,
        text: `${title} sentence ${index + 1}.`,
        textStartOffset: 0,
        textEndOffset: title.length + 20,
        timeStartMs: index * sentenceDurationMs,
        timeEndMs: (index + 1) * sentenceDurationMs,
        alignmentStatus: 'manual' as const,
        excludedFromExercises: false,
        createdAt: '2026-11-02T00:00:00Z',
      },
      mediaId: 'media',
      entryId: id,
      sectionPath,
      unitTitle: title,
      translation: null,
      blanks: [],
      mode: 'sentence' as const,
    })),
  };
}

function selected(units: UnitFixture[]): SelectedShelfEntry[] {
  return units.map(({ entry }) => ({ entry, path: [] }));
}

function group(units: UnitFixture[]): ExportGroup {
  const sentences = units.flatMap((item) => item.sentences);
  const paths = sentences.map((sentence) => sentence.sectionPath ?? []);
  const sectionPath = paths.find((path) => path.length) ?? [];
  return {
    key: units.map((item) => item.entry.id).join(':'),
    title: 'Daily',
    path: sectionPath,
    mode: 'sentence',
    sentences,
  };
}

function options(
  minutesPerDay: number,
  crossSections: boolean,
  kind: 'daily' | 'unit' = 'daily',
): ShelfExportOptions {
  return {
    entryIds: [],
    mode: 'sentence',
    missingExercise: 'sentence',
    split: kind === 'daily' ? { kind, minutesPerDay, crossSections } : { kind, maxMinutes: null },
    audio: {
      pauseSeconds: 0,
      repeat: 1,
      speed: 1,
      includeOriginal: false,
      sentenceClips: false,
    },
    document: { format: 'docx', title: 'Test', answers: 'appendix', includeTranscript: true },
    translation: { include: 'none', missing: 'blank', layout: 'interleaved' },
  };
}
