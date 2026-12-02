import type { SegmentTranslation } from '../../api/proposed';
import { translate, type Locale } from '../../i18n/messages';
import { listeningReviewNotes } from '../../lib/alignment-review';
import type { ResolvedSegmentTiming } from '../../lib/segment-timing';
import type { ReviewSentence } from './review-logic';
import type { EditableTranscriptSegment } from './review-workspace-types';
import { hasChinese } from './source-language';
import { translationOriginLabel, translationOriginTag } from './translation-origin';

export function buildReviewSentences(
  segments: EditableTranscriptSegment[],
  translations: ReadonlyMap<string, SegmentTranslation>,
  transcriptKind: 'provided' | 'transcription' | 'edited' | null,
  resolvedById: ReadonlyMap<string, ResolvedSegmentTiming<EditableTranscriptSegment>>,
  durationMs: number | null,
  subtitleEvidence = false,
  translationsLoaded = true,
  locale: Locale = 'zh-CN',
): ReviewSentence[] {
  const rows = segments.filter((segment) => !segment.source.metadata);
  const sourceLabel =
    transcriptKind === 'provided' ? '导入' : transcriptKind === 'transcription' ? '转写' : '手改';
  return rows.map((segment, index) => {
    const translation = translations.get(segment.id);
    const translationText = segment.translationDraft ?? translation?.text ?? '';
    const resolved = resolvedById.get(segment.id);
    const startMs = resolved?.resolvedStartMs ?? segment.startMs;
    const endMs = segment.endMs;
    const notes = listeningReviewNotes(segment.source.alignmentReview);
    const hasInvalidRange =
      startMs == null ||
      endMs == null ||
      endMs <= startMs ||
      startMs < 0 ||
      (durationMs != null && (startMs >= durationMs || endMs > durationMs));
    const changed =
      segment.text !== segment.source.text ||
      startMs !== segment.source.timeStartMs ||
      endMs !== segment.source.timeEndMs ||
      segment.excluded !== segment.source.excludedFromExercises;
    const status = changed ? 'needs_review' : segment.source.alignmentStatus;
    const requiresConfirmation = !['aligned', 'manual'].includes(status);
    const translationNeedsReview =
      !segment.excluded &&
      (segment.translationNeedsReview ?? segment.source.translationNeedsReview ?? false) &&
      translationsLoaded;
    const translationReviewMessage = translationText.trim() ? '译文待复核' : '译文待补';
    const sourceHasChinese = !segment.excluded && hasChinese(segment.text);
    const reviewMessage = segment.excluded
      ? null
      : sourceHasChinese
        ? '原文混入了中文'
        : translationNeedsReview
          ? translationReviewMessage
          : hasInvalidRange
            ? '时间范围无效或不完整'
            : notes
              ? notes.map((note) => translate(locale, note)).join(locale === 'en' ? ' · ' : '；')
              : requiresConfirmation
                ? '时间范围待试听确认'
                : null;
    const reviewState: ReviewSentence['reviewState'] = segment.excluded
      ? 'confirmed'
      : sourceHasChinese || translationNeedsReview || hasInvalidRange
        ? 'problem'
        : status === 'manual'
          ? 'confirmed'
          : notes
            ? 'low-confidence'
            : requiresConfirmation
              ? 'pending'
              : 'confirmed';
    const engine = segment.source.alignmentReview?.engine.toLocaleLowerCase() ?? '';
    const resolvedSourceLabel =
      segment.text !== segment.source.text
        ? '手改'
        : // Rows written before translation layers had origins arrived with their source.
          (translation?.source === 'subtitle' && !translation.origin) ||
            subtitleEvidence ||
            engine.includes('ocr') ||
            engine.includes('subtitle')
          ? '字幕'
          : engine.includes('asr') || engine.includes('speech')
            ? '转写'
            : sourceLabel;
    return {
      id: segment.id,
      ordinal: index + 1,
      text: segment.text,
      startMs,
      endMs,
      excluded: segment.excluded,
      source: segment.source,
      translation: translationText,
      translationOrigin:
        translation && translationText === translation.text
          ? translationOriginTag(translation)
          : null,
      translationNeedsReview,
      pendingPersistence: Boolean(segment.originSegmentId),
      reviewMessage,
      reviewState,
      sourceLabel: resolvedSourceLabel,
      sourceHasChinese,
    };
  });
}

export function translationStatus(
  state: { state: 'dirty' | 'saving' | 'saved' | 'error'; message?: string } | undefined,
  item: SegmentTranslation | undefined,
  locale: Locale,
) {
  if (state?.state === 'saving') return translate(locale, '保存中…');
  if (state?.state === 'dirty') return translate(locale, '有未保存修改');
  if (state?.state === 'saved') return translate(locale, '已保存');
  if (state?.state === 'error') return translate(locale, state.message || '保存失败');
  return item
    ? translate(locale, '已保存 · {0}', undefined, [translationOriginLabel(item, locale)])
    : translate(locale, '未保存');
}
