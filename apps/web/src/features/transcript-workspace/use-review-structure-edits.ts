import { useEffect, useState } from 'react';
import { useCopy } from '../../i18n/context';
import {
  deleteTranscriptSegments,
  mergeTranscriptSegment,
  splitTranscriptSegment,
} from './review-logic';
import type { EditableTranscriptSegment } from './review-workspace-types';
import { cleanSourceChinese, describeSourceChineseCleanup } from './source-language';
import type { ResolvedSegmentTiming } from '../../lib/segment-timing';
import { useReviewTranslations } from './use-review-translations';

export interface TranslationSplitProposal {
  firstSegmentId: string;
  secondSegmentId: string;
  firstText: string;
  secondText: string;
}

export function useReviewStructureEdits({
  revisionId,
  current,
  segments,
  mediaId,
  positionMs,
  resolvedById,
  translation,
  replace,
  commit,
  onSelect,
  onSaveDraft,
  setNotice,
}: {
  revisionId: string | null;
  current: EditableTranscriptSegment | null;
  segments: EditableTranscriptSegment[];
  mediaId: string | null;
  positionMs: number;
  resolvedById: ReadonlyMap<string, ResolvedSegmentTiming<EditableTranscriptSegment>>;
  translation: ReturnType<typeof useReviewTranslations>;
  replace: (segments: EditableTranscriptSegment[]) => void;
  commit: (segments: EditableTranscriptSegment[]) => void;
  onSelect: (id: string) => void;
  onSaveDraft: () => Promise<{ revisionId: string; segments: readonly { id: string }[] } | null>;
  setNotice: (message: string) => void;
}) {
  const t = useCopy();
  const [translationSplitProposal, setTranslationSplitProposal] =
    useState<TranslationSplitProposal | null>(null);

  useEffect(() => {
    setTranslationSplitProposal(null);
  }, [revisionId]);

  function withTranslationDrafts(items: EditableTranscriptSegment[]) {
    return items.map((segment) => ({
      ...segment,
      translationNeedsReview:
        segment.translationNeedsReview ?? segment.source.translationNeedsReview ?? false,
      translationDraft:
        segment.translationDraft ??
        translation.drafts[segment.id] ??
        translation.bySegmentId.get(segment.id)?.text ??
        '',
    }));
  }

  function canEditStructureWithTranslations() {
    if (translation.loaded) return true;
    setNotice('正在读取已有译文，请稍后重试句子结构操作。');
    return false;
  }

  function splitCurrent() {
    if (!current || current.excluded || current.source.metadata || !mediaId) return;
    if (!canEditStructureWithTranslations()) return;
    const effectiveStart = resolvedById.get(current.id)?.resolvedStartMs ?? current.startMs;
    if (
      effectiveStart == null ||
      current.endMs == null ||
      positionMs <= effectiveStart ||
      positionMs >= current.endMs
    ) {
      setNotice('请先把播放头移到本句范围内，再拆分。');
      return;
    }
    const result = splitTranscriptSegment(
      withTranslationDrafts(segments),
      current.id,
      positionMs,
      effectiveStart,
    );
    if (!result) {
      setNotice('本句至少需要两个词，才能在播放头附近拆分。');
      return;
    }
    replace(result.segments);
    onSelect(result.activeId);
    setTranslationSplitProposal(
      result.translationSuggestion
        ? {
            firstSegmentId: current.id,
            secondSegmentId: result.activeId,
            firstText: result.translationSuggestion.first,
            secondText: result.translationSuggestion.second,
          }
        : null,
    );
    setNotice('已拆分。本次变更可用 Ctrl+Z 撤销。');
  }

  function merge(direction: 'next' | 'previous') {
    if (!current) return;
    if (!canEditStructureWithTranslations()) return;
    const result = mergeTranscriptSegment(withTranslationDrafts(segments), current.id, direction);
    if (!result) return;
    setTranslationSplitProposal(null);
    replace(result.segments);
    onSelect(result.activeId);
    setNotice(`已合并${direction === 'next' ? '下一句' : '上一句'}，可用 Ctrl+Z 撤销。`);
  }

  function deleteSegments(ids: readonly string[]) {
    if (!canEditStructureWithTranslations()) return false;
    const result = deleteTranscriptSegments(segments, ids);
    if (!result) {
      setNotice('文稿至少要保留一句。');
      return false;
    }
    setTranslationSplitProposal(null);
    replace(result.segments);
    onSelect(result.activeId);
    setNotice(
      result.deleted === 1
        ? '已删除这句，可用 Ctrl+Z 撤销。'
        : `已删除 ${result.deleted} 句，可用 Ctrl+Z 撤销。`,
    );
    return true;
  }

  /** Takes leaked Chinese out of the source text of the given sentences (all when omitted). */
  function removeSourceChinese(ids?: readonly string[]) {
    if (!canEditStructureWithTranslations()) return false;
    const result = cleanSourceChinese(withTranslationDrafts(segments), ids && new Set(ids));
    if (!result.moved && !result.dropped && !result.removed) return false;
    setTranslationSplitProposal(null);
    replace(result.segments);
    const kept = new Set(result.segments.map((segment) => segment.id));
    if (current && !kept.has(current.id)) {
      const index = segments.findIndex((segment) => segment.id === current.id);
      const next =
        segments.slice(index).find((segment) => kept.has(segment.id)) ?? result.segments.at(-1);
      if (next) onSelect(next.id);
    }
    setNotice(describeSourceChineseCleanup(result, t));
    return true;
  }

  function changeCurrentTranslation(text: string) {
    if (!current) return;
    if (translationSplitProposal?.secondSegmentId === current.id) {
      setTranslationSplitProposal((proposal) =>
        proposal ? { ...proposal, secondText: text } : proposal,
      );
      return;
    }
    translation.change(current.id, text);
    replace(
      segments.map((segment) =>
        segment.id === current.id
          ? {
              ...segment,
              translationDraft: text,
              translationNeedsReview: !text.trim(),
            }
          : segment,
      ),
    );
  }

  function updateFirstTranslationProposal(text: string) {
    setTranslationSplitProposal((proposal) =>
      proposal ? { ...proposal, firstText: text } : proposal,
    );
  }

  function confirmTranslationSplit() {
    if (!translationSplitProposal) return;
    const updated = segments.map((segment) =>
      segment.id === translationSplitProposal.firstSegmentId
        ? { ...segment, translationDraft: translationSplitProposal.firstText }
        : segment.id === translationSplitProposal.secondSegmentId
          ? {
              ...segment,
              translationDraft: translationSplitProposal.secondText,
              translationNeedsReview: !translationSplitProposal.secondText.trim(),
            }
          : segment,
    );
    commit(updated);
    setTranslationSplitProposal(null);
    setNotice('已确认译文拆分，可用 Ctrl+Z 撤销拆分。');
  }

  async function translateCurrent() {
    if (!current) return;
    if (!translation.data?.model.configured) {
      setNotice('未配置文字模型，请手动填写本句译文。');
      return;
    }
    const currentIndex = segments.findIndex((segment) => segment.id === current.id);
    const saved = await onSaveDraft();
    if (!saved) return;
    const savedSegment = saved.segments[currentIndex];
    if (!savedSegment) {
      setNotice('保存后的句子对应关系未找到，请刷新页面后重试。');
      return;
    }
    await translation.generateMissing([savedSegment.id], saved.revisionId);
  }

  return {
    translationSplitProposal,
    splitCurrent,
    mergeNext: () => merge('next'),
    mergePrevious: () => merge('previous'),
    deleteSegments,
    removeSourceChinese,
    changeCurrentTranslation,
    updateFirstTranslationProposal,
    confirmTranslationSplit,
    translateCurrent,
    clearTranslationSplitProposal: () => setTranslationSplitProposal(null),
  };
}
