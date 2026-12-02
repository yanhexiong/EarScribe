import { hasChinese, splitSourceChinese } from '@listening/contracts';
import type { Message } from '../../i18n/messages';
import type { EditableTranscriptSegment } from './review-workspace-types';

/** The backend enforces the same rule on every write (FE-54). */
export { hasChinese, splitSourceChinese };

export interface SourceChineseCleanup {
  segments: EditableTranscriptSegment[];
  /** Sentences whose Chinese moved into their empty translation. */
  moved: number;
  /** Sentences whose Chinese was dropped because they already had a translation. */
  dropped: number;
  /** Sentences that held only Chinese and were removed. */
  removed: number;
}

/**
 * Takes Chinese out of English source sentences. A fragment moves into the translation only
 * when that is empty: a stray "对。" next to a translated sentence usually belongs to another
 * line, so it is dropped there. A sentence that is only Chinese was a translation line taken
 * for source text and is removed. Metadata and excluded rows are left alone.
 */
export function cleanSourceChinese(
  segments: readonly EditableTranscriptSegment[],
  ids?: ReadonlySet<string>,
): SourceChineseCleanup {
  let moved = 0;
  let dropped = 0;
  let removed = 0;
  const next = segments.flatMap((segment) => {
    if (
      (ids && !ids.has(segment.id)) ||
      segment.excluded ||
      segment.source.metadata ||
      !hasChinese(segment.text)
    )
      return [segment];
    const { english, chinese } = splitSourceChinese(segment.text);
    if (!english) {
      removed += 1;
      return [];
    }
    const translation = segment.translationDraft ?? '';
    if (translation.trim()) {
      dropped += 1;
      return [{ ...segment, text: english }];
    }
    moved += 1;
    return [{ ...segment, text: english, translationDraft: chinese, translationNeedsReview: true }];
  });
  return { segments: next, moved, dropped, removed };
}

export function describeSourceChineseCleanup(
  { moved, dropped, removed }: SourceChineseCleanup,
  t: Message,
) {
  const parts = [
    moved ? t('{0} 句的中文移到了空译文', undefined, [moved]) : '',
    dropped ? t('{0} 句已有译文，去掉了多余的中文', undefined, [dropped]) : '',
    removed ? t('删除了 {0} 句只有中文的句子', undefined, [removed]) : '',
  ].filter(Boolean);
  return t('已清理原文中的中文：{0}。可用 Ctrl+Z 撤销。', undefined, [parts.join(t('，', ', '))]);
}
