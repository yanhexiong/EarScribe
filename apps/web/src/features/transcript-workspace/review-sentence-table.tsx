import { StudioSummary } from '../../components/studio-summary';
import { useCopy } from '../../i18n/context';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CircleAlert, CircleDot, Search, SearchCheck, SquareCheck, X } from 'lucide-react';
import {
  countReviewSentences,
  estimateReviewRowHeight,
  filterReviewSentences,
  formatReviewTime,
  previewSentenceReplacement,
  rowRange,
  type ReviewFilter,
  type ReviewSentence,
  virtualWindow,
} from './review-logic';
import './review-sentence-table.css';

export interface ReviewSentenceTableProps {
  sentences: ReviewSentence[];
  activeId: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onReplace: (replacements: ReadonlyMap<string, string>) => void;
  onSearchFocus?: (focus: () => void) => void;
  /** Opens the sentence menu at a viewport point (pointer, or the row for the keyboard). */
  onRowMenu?: (id: string, point: { x: number; y: number }, view: { filtered: boolean }) => void;
  /** Rows picked with Ctrl/Shift+click for bulk actions; the active row is separate. */
  selectedIds?: ReadonlySet<string>;
  onSelectionChange?: (ids: string[]) => void;
  /** Changing this number shows every sentence again, so the active row can be located. */
  revealToken?: number;
}

const filters: Array<{ value: ReviewFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待确认' },
  { value: 'low-confidence', label: '低置信' },
  { value: 'problems', label: '有问题' },
  { value: 'confirmed', label: '已确认' },
];

function statusPresentation(sentence: ReviewSentence) {
  if (sentence.excluded)
    return { label: '已排除', icon: <X size={14} aria-hidden="true" />, kind: 'excluded' };
  if (sentence.reviewState === 'problem')
    return {
      label: sentence.sourceHasChinese
        ? '原文含中文'
        : sentence.translationNeedsReview
          ? (sentence.reviewMessage ?? '有问题')
          : '有问题',
      icon: <CircleAlert size={14} aria-hidden="true" />,
      kind: 'problem',
    };
  if (sentence.reviewState === 'low-confidence')
    return {
      label: '低置信',
      icon: <CircleAlert size={14} aria-hidden="true" />,
      kind: 'low',
    };
  if (sentence.reviewState === 'pending')
    return { label: '待确认', icon: <CircleDot size={14} aria-hidden="true" />, kind: 'pending' };
  return { label: '已确认', icon: <Check size={14} aria-hidden="true" />, kind: 'confirmed' };
}

export function ReviewSentenceTable({
  sentences,
  activeId,
  disabled = false,
  onSelect,
  onEdit,
  onReplace,
  onSearchFocus,
  onRowMenu,
  selectedIds = new Set<string>(),
  onSelectionChange,
  revealToken = 0,
}: ReviewSentenceTableProps) {
  const t = useCopy();
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(520);
  const [width, setWidth] = useState(800);
  const [measuredHeights, setMeasuredHeights] = useState<Map<string, number>>(() => new Map());
  const viewport = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const rowElements = useRef(new Map<string, HTMLDivElement>());
  const rowObserver = useRef<ResizeObserver | null>(null);
  const measuredWidth = useRef(width);
  const scrollGeneration = useRef(0);
  const pendingCorrection = useRef<{ id: string; generation: number } | null>(null);
  const programmaticScroll = useRef(false);
  // Shift+click extends from the last row clicked without Shift (or the active row).
  const rangeAnchor = useRef<string | null>(null);
  const activeAtPointerDown = useRef(activeId);
  const counts = useMemo(() => countReviewSentences(sentences), [sentences]);
  const visible = useMemo(
    () => filterReviewSentences(sentences, filter, query),
    [sentences, filter, query],
  );
  const heights = useMemo(
    () =>
      visible.map(
        (sentence) =>
          measuredHeights.get(sentence.id) ??
          estimateReviewRowHeight(sentence.text, sentence.translation || '', width),
      ),
    [visible, width, measuredHeights],
  );
  const window = useMemo(
    () => virtualWindow(heights, scrollTop, viewportHeight),
    [heights, scrollTop, viewportHeight],
  );
  const replacementPreview = useMemo(
    () => previewSentenceReplacement(sentences, search, replacement),
    [sentences, search, replacement],
  );

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setViewportHeight(element.clientHeight);
      setWidth(element.clientWidth);
    });
    observer.observe(element);
    setViewportHeight(element.clientHeight);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (measuredWidth.current === width) return;
    measuredWidth.current = width;
    setMeasuredHeights(new Map());
  }, [width]);

  useEffect(() => {
    rowObserver.current = new ResizeObserver((entries) => {
      setMeasuredHeights((current) => {
        const next = new Map(current);
        let changed = false;
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.rowId;
          if (!id) continue;
          const height = Math.ceil((entry.target as HTMLElement).getBoundingClientRect().height);
          if (Number.isFinite(height) && height > 0 && next.get(id) !== height) {
            next.set(id, height);
            changed = true;
          }
        }
        return changed ? next : current;
      });
    });
    rowElements.current.forEach((element) => rowObserver.current?.observe(element));
    return () => {
      rowObserver.current?.disconnect();
      rowObserver.current = null;
    };
  }, []);

  const scrollActiveIntoView = useCallback(() => {
    if (!activeId) return;
    const index = visible.findIndex((sentence) => sentence.id === activeId);
    const element = viewport.current;
    if (index < 0 || !element) return;
    const top = heights.slice(0, index).reduce((sum, height) => sum + height, 0);
    const bottom = top + heights[index]!;
    const nextScrollTop =
      top < element.scrollTop
        ? top
        : bottom > element.scrollTop + element.clientHeight
          ? Math.max(0, bottom - element.clientHeight)
          : element.scrollTop;
    if (nextScrollTop === element.scrollTop) return;
    programmaticScroll.current = true;
    element.scrollTop = nextScrollTop;
    requestAnimationFrame(() => {
      programmaticScroll.current = false;
    });
  }, [activeId, heights, visible]);
  const scrollActiveIntoViewRef = useRef(scrollActiveIntoView);
  scrollActiveIntoViewRef.current = scrollActiveIntoView;

  useEffect(() => {
    pendingCorrection.current = { id: activeId, generation: scrollGeneration.current };
    scrollActiveIntoViewRef.current();
  }, [activeId, filter, query]);

  useEffect(() => {
    const pending = pendingCorrection.current;
    if (
      !pending ||
      pending.id !== activeId ||
      pending.generation !== scrollGeneration.current ||
      !measuredHeights.has(activeId)
    )
      return;
    scrollActiveIntoViewRef.current();
    pendingCorrection.current = null;
  }, [activeId, measuredHeights]);

  useEffect(() => {
    if (!revealToken) return;
    setFilter('all');
    setQuery('');
  }, [revealToken]);

  function pickRow(id: string, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    if (onSelectionChange && (event.ctrlKey || event.metaKey)) {
      const next = new Set(selectedIds.size ? selectedIds : [activeAtPointerDown.current]);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      rangeAnchor.current = id;
      onSelectionChange([...next].filter(Boolean));
    } else if (onSelectionChange && event.shiftKey) {
      const anchor = rangeAnchor.current ?? activeAtPointerDown.current;
      onSelectionChange(
        rowRange(
          visible.map((sentence) => sentence.id),
          anchor,
          id,
        ),
      );
    } else {
      rangeAnchor.current = id;
      if (selectedIds.size) onSelectionChange?.([]);
    }
    onSelect(id);
  }

  useEffect(() => {
    onSearchFocus?.(() => {
      setShowReplace(true);
      requestAnimationFrame(() => replaceInput.current?.focus());
    });
  }, [onSearchFocus]);

  function attachRow(id: string, element: HTMLDivElement | null) {
    const existing = rowElements.current.get(id);
    if (existing && existing !== element) rowObserver.current?.unobserve(existing);
    if (element) {
      rowElements.current.set(id, element);
      rowObserver.current?.observe(element);
    } else {
      rowElements.current.delete(id);
    }
  }

  return (
    <section className="review-sentence-table" aria-label={t('文稿句子表')}>
      <div className="review-sentence-table__toolbar">
        <div className="review-sentence-table__filters" role="group" aria-label={t('筛选文稿句子')}>
          {filters.map((item) => {
            const count =
              item.value === 'all'
                ? counts.all
                : item.value === 'pending'
                  ? counts.pending
                  : item.value === 'low-confidence'
                    ? counts.lowConfidence
                    : item.value === 'problems'
                      ? counts.problems
                      : counts.confirmed;
            return (
              <button
                type="button"
                key={item.value}
                className={filter === item.value ? 'is-active' : ''}
                aria-pressed={filter === item.value}
                onClick={() => setFilter(item.value)}
              >
                {t(item.label)} <span>{count}</span>
              </button>
            );
          })}
        </div>
        <label className="review-sentence-table__search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={searchInput}
            value={query}
            aria-label={t('搜索文稿')}
            placeholder={t('搜索原文或译文')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button
              className="icon-button"
              type="button"
              aria-label={t('清除搜索')}
              onClick={() => setQuery('')}
            >
              <X size={14} />
            </button>
          ) : null}
        </label>
        <button
          type="button"
          className={'button button--outline button--small' + (showReplace ? ' is-active' : '')}
          aria-expanded={showReplace}
          onClick={() => setShowReplace((current) => !current)}
        >
          <SearchCheck size={15} aria-hidden="true" />
          {t(' 搜索替换')}
        </button>
      </div>

      {showReplace ? (
        <section className="review-replace" aria-label={t('搜索替换')}>
          <label>
            {t('查找')}
            <input
              ref={replaceInput}
              aria-label={t('替换查找内容')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label>
            {t('替换为')}
            <input value={replacement} onChange={(event) => setReplacement(event.target.value)} />
          </label>
          <div className="review-replace__summary" role="status">
            {replacementPreview.length
              ? t('影响 {0} 句，共 {1} 处', undefined, [
                  replacementPreview.length,
                  replacementPreview.reduce((sum, row) => sum + row.occurrences, 0),
                ])
              : search
                ? t('没有匹配句子')
                : t('输入查找内容以预览变更')}
          </div>
          {replacementPreview.length ? (
            <details className="review-replace__preview">
              <StudioSummary>{t('预览受影响的句子')}</StudioSummary>
              <ol>
                {replacementPreview.map((row) => (
                  <li key={row.id}>
                    <span>{t('第 {0} 句', undefined, [row.ordinal])}</span>
                    <del>{row.before}</del>
                    <strong>{row.after}</strong>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          <button
            type="button"
            className="button button--primary button--small"
            disabled={disabled || !replacementPreview.length}
            onClick={() => {
              onReplace(new Map(replacementPreview.map((row) => [row.id, row.after])));
              setSearch('');
              setReplacement('');
              setShowReplace(false);
            }}
          >
            {t('替换全部')}
          </button>
        </section>
      ) : null}

      <div className="review-sentence-table__head" aria-hidden="true">
        <span>#</span>
        <span>{t('开始')}</span>
        <span>{t('结束')}</span>
        <span>{t('原文 / 译文')}</span>
        <span>{t('来源')}</span>
        <span>{t('状态')}</span>
      </div>
      <div
        className="review-sentence-table__viewport"
        ref={viewport}
        role="listbox"
        data-shortcuts-workspace-list
        aria-label={t('文稿句子')}
        aria-multiselectable={onSelectionChange ? true : undefined}
        aria-activedescendant={activeId ? `review-row-${activeId}` : undefined}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop);
          if (!programmaticScroll.current) {
            scrollGeneration.current += 1;
            pendingCorrection.current = null;
          }
        }}
        data-testid="review-sentence-viewport"
      >
        {visible.length ? (
          <div style={{ paddingTop: window.top, paddingBottom: window.bottom }}>
            {visible.slice(window.start, window.end).map((sentence) => {
              const state = statusPresentation(sentence);
              return (
                <div
                  ref={(element) => attachRow(sentence.id, element)}
                  key={sentence.id}
                  className={
                    'review-sentence-row' +
                    (sentence.id === activeId ? ' is-active' : '') +
                    (selectedIds.has(sentence.id) ? ' is-selected' : '')
                  }
                  aria-checked={selectedIds.size ? selectedIds.has(sentence.id) : undefined}
                  id={`review-row-${sentence.id}`}
                  data-row-id={sentence.id}
                  role="option"
                  tabIndex={disabled ? -1 : 0}
                  aria-selected={sentence.id === activeId}
                  aria-label={t('选择第 {0} 句', undefined, [sentence.ordinal])}
                  onPointerDown={(event) => {
                    activeAtPointerDown.current = activeId;
                    // Shift+click picks a range; it should not also select page text.
                    if (event.shiftKey) event.preventDefault();
                  }}
                  onClick={(event) => pickRow(sentence.id, event)}
                  onFocus={() => onSelect(sentence.id)}
                  onDoubleClick={() => onEdit(sentence.id)}
                  onContextMenu={(event) => {
                    if (!onRowMenu || disabled) return;
                    event.preventDefault();
                    // Right click outside the selection acts on that row alone.
                    if (selectedIds.size && !selectedIds.has(sentence.id)) onSelectionChange?.([]);
                    onRowMenu(
                      sentence.id,
                      { x: event.clientX, y: event.clientY },
                      { filtered: filter !== 'all' || query !== '' },
                    );
                  }}
                  onKeyDown={(event) => {
                    if (!onRowMenu || disabled) return;
                    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    const box = event.currentTarget.getBoundingClientRect();
                    onRowMenu(
                      sentence.id,
                      { x: box.left + 24, y: box.bottom },
                      { filtered: filter !== 'all' || query !== '' },
                    );
                  }}
                >
                  <span className="review-sentence-row__ordinal">
                    {selectedIds.has(sentence.id) ? (
                      <SquareCheck size={13} aria-label={t('已选中')} />
                    ) : null}
                    {String(sentence.ordinal).padStart(2, '0')}
                  </span>
                  <time>{formatReviewTime(sentence.startMs)}</time>
                  <time>{formatReviewTime(sentence.endMs)}</time>
                  <span className="review-sentence-row__text">
                    <span lang="en">{sentence.text || t('（空句）')}</span>
                    {sentence.translation ? (
                      <span lang="zh-CN" className="review-sentence-row__translation">
                        {sentence.translation}
                        {sentence.translationOrigin ? (
                          <small className="review-sentence-row__translation-origin">
                            {sentence.translationOrigin}
                          </small>
                        ) : null}
                      </span>
                    ) : null}
                    <span className="review-sentence-row__mobile-meta">
                      {formatReviewTime(sentence.startMs)}–{formatReviewTime(sentence.endMs)} ·{' '}
                      {t(sentence.sourceLabel)} · {t(state.label)}
                    </span>
                  </span>
                  <span className="review-sentence-row__source">{t(sentence.sourceLabel)}</span>
                  <span className={'review-sentence-row__status is-' + state.kind}>
                    {state.icon} {t(state.label)}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="review-sentence-table__empty">{t('没有符合条件的句子。')}</p>
        )}
      </div>
      <p className="review-sentence-table__footer">
        {selectedIds.size
          ? t('已选中 {0} 句，右键可批量处理，Esc 取消选择。', undefined, [selectedIds.size])
          : t('显示 {0} / {1} 句。双击编辑，右键更多操作，Ctrl/Shift+点击多选。', undefined, [
              visible.length,
              sentences.length,
            ])}
      </p>
    </section>
  );
}
