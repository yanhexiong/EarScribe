import type { TranslationImportCue, TranslationImportTaskOutput } from '@listening/contracts';
import type { SegmentTranslation } from '../../api/proposed';
import { translate, type Locale } from '../../i18n/messages';

type OriginCarrier = Pick<SegmentTranslation, 'source' | 'origin'>;

/** Where a sentence's Chinese came from, in full. Older rows carry only `source`. */
export function translationOriginLabel(
  item: OriginCarrier | undefined,
  locale: Locale = 'zh-CN',
): string | null {
  if (!item) return null;
  const origin = item.origin;
  switch (origin?.kind) {
    case 'subtitle_file':
      return translate(locale, '字幕文件 {0}', undefined, [origin.fileName]);
    case 'caption_track':
      return translate(locale, '平台中文字幕（{0}）', undefined, [origin.trackLanguage]);
    case 'ocr':
      return translate(locale, '画面字幕');
    case 'model':
      return origin.model
        ? translate(locale, 'AI 翻译（{0}）', undefined, [origin.model])
        : translate(locale, 'AI 翻译');
    case 'user':
      return translate(locale, '手动');
  }
  return translate(locale, sourceLabel(item.source));
}

/** The short tag beside a translation in the sentence list. */
export function translationOriginTag(item: OriginCarrier | undefined): string | null {
  if (!item) return null;
  switch (item.origin?.kind) {
    case 'subtitle_file':
      return '字幕文件';
    case 'caption_track':
      return '平台字幕';
    case 'ocr':
      return '画面字幕';
    case 'model':
      return 'AI';
    case 'user':
      return '手动';
  }
  return item.source === 'model' ? 'AI' : sourceLabel(item.source);
}

function sourceLabel(source: SegmentTranslation['source']) {
  return source === 'subtitle' ? '字幕' : source === 'model' ? 'AI 翻译' : '手动';
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

function isCue(value: unknown): value is TranslationImportCue {
  if (!value || typeof value !== 'object') return false;
  const cue = value as Record<string, unknown>;
  const time = (field: unknown) => field === null || typeof field === 'number';
  return typeof cue.text === 'string' && time(cue.timeStartMs) && time(cue.timeEndMs);
}

/** The import task's output, or null when it does not have the documented shape. */
export function readTranslationImportOutput(value: unknown): TranslationImportTaskOutput | null {
  if (!value || typeof value !== 'object') return null;
  const output = value as Record<string, unknown>;
  const counts = ['filledCount', 'replacedCount', 'keptCount', 'conflictCount', 'noCueCount'].map(
    (key) => count(output[key]),
  );
  if (typeof output.revisionId !== 'string' || counts.some((value) => value === null)) return null;
  const [filledCount, replacedCount, keptCount, conflictCount, noCueCount] = counts as number[];
  return {
    revisionId: output.revisionId,
    filledCount: filledCount!,
    replacedCount: replacedCount!,
    keptCount: keptCount!,
    conflictCount: conflictCount!,
    noCueCount: noCueCount!,
    unmatchedCues: Array.isArray(output.unmatchedCues) ? output.unmatchedCues.filter(isCue) : [],
  };
}

/** One line per outcome that happened, most important first. */
export function translationImportSummary(
  output: TranslationImportTaskOutput,
  locale: Locale = 'zh-CN',
): string[] {
  return [
    ...importCountsSummary(output, locale),
    ...(output.unmatchedCues.length
      ? [
          translate(locale, '{0} 条字幕没对上任何句子（见下方列表）', undefined, [
            output.unmatchedCues.length,
          ]),
        ]
      : []),
  ];
}

type ImportCounts = Pick<
  TranslationImportTaskOutput,
  'filledCount' | 'replacedCount' | 'keptCount' | 'conflictCount' | 'noCueCount'
>;

function importCountsSummary(output: ImportCounts, locale: Locale): string[] {
  const lines = [
    output.filledCount || !output.replacedCount
      ? translate(locale, '填入 {0} 句原本没有译文的句子', undefined, [output.filledCount])
      : '',
    output.replacedCount
      ? translate(locale, '替换 {0} 句已有译文', undefined, [output.replacedCount])
      : '',
    output.keptCount
      ? translate(locale, '{0} 句按覆盖范围保留了原译文', undefined, [output.keptCount])
      : '',
    output.conflictCount
      ? translate(locale, '{0} 句在导入期间被改过，没有覆盖', undefined, [output.conflictCount])
      : '',
    output.noCueCount
      ? translate(locale, '{0} 句没有对上字幕，仍是原样', undefined, [output.noCueCount])
      : '',
  ];
  return lines.filter(Boolean);
}

export interface AcquiredTranslation {
  /** The separate translation source, when the task had one and it ran. */
  imported: (ImportCounts & { unmatchedCueCount: number }) | null;
  /** Translations moved over from the revision the new transcript replaces. */
  carryover: { carriedCount: number; droppedCount: number } | null;
  /** The translation step failed; the transcript itself was saved. */
  error: string | null;
}

/** Bounded scalar fields from TaskSummary; older tasks have nothing extra to show. */
export function readAcquiredTranslation(value: unknown): AcquiredTranslation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const carriedCount = count(Reflect.get(value, 'translationCarriedCount'));
  const droppedCount = count(Reflect.get(value, 'translationDroppedCount'));
  const rawError = Reflect.get(value, 'translationImportError');
  const error = typeof rawError === 'string' && rawError.trim() ? rawError.trim() : null;
  const result: AcquiredTranslation = {
    imported: error ? null : readAcquiredImportCounts(value),
    carryover:
      carriedCount === null || droppedCount === null ? null : { carriedCount, droppedCount },
    error,
  };
  return result.imported || result.carryover || result.error ? result : null;
}

function readAcquiredImportCounts(value: object): AcquiredTranslation['imported'] {
  const filledCount = count(Reflect.get(value, 'translationFilledCount'));
  const replacedCount = count(Reflect.get(value, 'translationReplacedCount'));
  const keptCount = count(Reflect.get(value, 'translationKeptCount'));
  const conflictCount = count(Reflect.get(value, 'translationConflictCount'));
  const noCueCount = count(Reflect.get(value, 'translationNoCueCount'));
  const unmatchedCueCount = count(Reflect.get(value, 'translationUnmatchedCueCount'));
  if (
    filledCount === null ||
    replacedCount === null ||
    keptCount === null ||
    conflictCount === null ||
    noCueCount === null ||
    unmatchedCueCount === null
  )
    return null;
  return { filledCount, replacedCount, keptCount, conflictCount, noCueCount, unmatchedCueCount };
}

export function acquiredTranslationSummary(
  acquired: AcquiredTranslation,
  locale: Locale = 'zh-CN',
): string[] {
  const carryover = acquired.carryover;
  return [
    carryover?.carriedCount
      ? translate(locale, '从上一版带过来 {0} 句译文', undefined, [carryover.carriedCount])
      : '',
    carryover?.droppedCount
      ? translate(locale, '{0} 条旧译文没能放进新句子（上一版里仍在）', undefined, [
          carryover.droppedCount,
        ])
      : '',
    ...(acquired.imported
      ? importCountsSummary(acquired.imported, locale).map(
          (line) => translate(locale, '另导入的译文：') + line,
        )
      : []),
    acquired.imported?.unmatchedCueCount
      ? translate(locale, '{0} 条字幕没对上任何句子，可在校对页重新「导入译文」查看', undefined, [
          acquired.imported.unmatchedCueCount,
        ])
      : '',
  ].filter(Boolean);
}
