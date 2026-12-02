import type { ShelfExportOptions, ShelfExportPlan } from '@listening/contracts';
import type { Runtime } from './runtime.js';
import { featureModelStatus } from './config.js';
import { groupShelfExportSentences } from './shelf-export-grouping.js';
import {
  dailySourceBudgetMs,
  shelfExportSentenceDuration,
  splitShelfExportGroups,
} from './shelf-export-splitting.js';
import { selectShelfExportEntries } from './shelf-export-selection.js';
import { safeExportName } from './shelf-export-names.js';

export type { ExportPart, ExportSentence } from './shelf-export-types.js';
export { safeExportName };

export function planShelfExport(
  runtime: Runtime,
  shelfId: string,
  options: ShelfExportOptions,
): { plan: ShelfExportPlan; parts: import('./shelf-export-types.js').ExportPart[] } {
  const shelf = runtime.library.getShelf(shelfId);
  const state = runtime.store.read({
    aggregate: 'revisions',
    ids: [
      ...new Set(
        shelf.entries.flatMap((entry) =>
          entry.materialRevisionId ? [entry.materialRevisionId] : [],
        ),
      ),
    ],
  });
  const selection = selectShelfExportEntries(shelf, options);
  const grouping = groupShelfExportSentences(state, options, selection);
  const parts = splitShelfExportGroups(grouping.groups, options, selection.selected);
  const modelStatus = featureModelStatus(runtime.dir, 'translation');
  const modelConfigured = modelStatus.configured;
  const unique = new Map(
    parts.flatMap((part) => part.sentences).map((sentence) => [sentence.segment.id, sentence]),
  );
  const missingCount = [...unique.values()].filter((sentence) => !sentence.translation).length;
  const warnings: string[] = [];
  const dailySettings = runtime.library.getPlanSettings();
  const minutesPerDay = dailySettings.dailyMinutes;
  if (options.split.kind === 'daily' && dailySettings.includeReviews)
    warnings.push('每日计划时长包含复习时间；本讲义按选定单元安排新内容，不包含复习。');
  if (
    options.split.kind === 'daily' &&
    selection.selected.some(
      ({ entry }) =>
        entry.availability === 'needs_exercise' &&
        parts.some((part) => part.entryIds.includes(entry.id)),
    )
  )
    warnings.push('缺少练习的单元没有每日计划时长估算，仍按原文纳入讲义。');
  if (
    options.split.kind === 'daily' &&
    hasUnsplittableDailySentence(selection.selected, parts, options.split.minutesPerDay)
  )
    warnings.push('有单句超过一天的估算预算，无法在句内拆开，实际时长可能超过每日上限。');
  if (
    options.translation.include !== 'none' &&
    missingCount &&
    (options.translation.missing === 'blank' || !modelConfigured)
  )
    warnings.push(
      `${missingCount} 句缺少译文，将留空${!modelConfigured ? `（${modelStatus.reason ?? '句子翻译模型未配置'}）` : ''}。`,
    );
  const maxMinutes =
    options.split.kind === 'unit' || options.split.kind === 'section'
      ? options.split.maxMinutes
      : null;
  if (maxMinutes && parts.some((part) => part.sourceDurationMs > maxMinutes * 60000))
    warnings.push('个别句子无法在句间进一步切开，实际时长可能超过上限。');
  return {
    parts,
    plan: {
      parts: parts.map(({ sentences, ...part }) => part),
      defaults: { minutesPerDay },
      skipped: grouping.skipped,
      totalAudioMs:
        options.audio.enabled === false
          ? 0
          : parts.reduce((total, part) => total + part.audioDurationMs, 0),
      translation:
        options.translation.include === 'none' ? null : { missingCount, modelConfigured },
      warnings,
    },
  };
}

function hasUnsplittableDailySentence(
  selected: ReturnType<typeof selectShelfExportEntries>['selected'],
  parts: readonly import('./shelf-export-types.js').ExportPart[],
  minutesPerDay: number,
): boolean {
  const estimateByEntry = new Map(selected.map(({ entry }) => [entry.id, entry.estimatedMinutes]));
  const sentencesByEntry = new Map<string, import('./shelf-export-types.js').ExportSentence[]>();
  for (const sentence of parts.flatMap((part) => part.sentences)) {
    const sentences = sentencesByEntry.get(sentence.entryId) ?? [];
    sentences.push(sentence);
    sentencesByEntry.set(sentence.entryId, sentences);
  }
  for (const [entryId, sentences] of sentencesByEntry) {
    const estimatedMinutes = estimateByEntry.get(entryId) ?? 0;
    if (estimatedMinutes <= minutesPerDay) continue;
    const sourceMs = sentences.reduce(
      (total, sentence) => total + shelfExportSentenceDuration(sentence),
      0,
    );
    const sourceBudgetMs = dailySourceBudgetMs(sourceMs, minutesPerDay, estimatedMinutes);
    if (sentences.some((sentence) => shelfExportSentenceDuration(sentence) > sourceBudgetMs))
      return true;
  }
  return false;
}
