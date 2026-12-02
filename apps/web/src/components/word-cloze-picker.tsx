import { useCopy } from '../i18n/context';
import { Fragment, useMemo, useState } from 'react';
import './word-cloze-picker.css';

export interface SelectedWordRange {
  startOffset: number;
  endOffset: number;
  answer: string;
}
const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' });

/** Native word boundaries retain source UTF-16 positions, including repeated words. */
export function WordClozePicker({
  text,
  blanks,
  disabled,
  onAdd,
}: {
  text: string;
  blanks: Array<{ startOffset: number; endOffset: number }>;
  disabled: boolean;
  onAdd: (ranges: SelectedWordRange[]) => void;
}) {
  const t = useCopy();
  const tokens = useMemo(() => [...wordSegmenter.segment(text)], [text]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const words = tokens.filter((token) => token.isWordLike);
  const overlaps = (start: number, end: number) =>
    blanks.some((blank) => start < blank.endOffset && end > blank.startOffset);
  const chosen = words.filter(
    (token) =>
      selected.has(token.index) && !overlaps(token.index, token.index + token.segment.length),
  );
  const contiguous =
    chosen.length > 1 &&
    chosen.every(
      (token, index) =>
        index === 0 ||
        /^\s+$/u.test(
          text.slice(chosen[index - 1]!.index + chosen[index - 1]!.segment.length, token.index),
        ),
    );
  function add(asPhrase: boolean) {
    if (!chosen.length || disabled || (asPhrase && !contiguous)) return;
    const ranges = asPhrase
      ? [
          {
            startOffset: chosen[0]!.index,
            endOffset: chosen.at(-1)!.index + chosen.at(-1)!.segment.length,
            answer: text.slice(
              chosen[0]!.index,
              chosen.at(-1)!.index + chosen.at(-1)!.segment.length,
            ),
          },
        ]
      : chosen.map((token) => ({
          startOffset: token.index,
          endOffset: token.index + token.segment.length,
          answer: token.segment,
        }));
    onAdd(ranges);
    setSelected(new Set());
  }
  return (
    <div className="word-cloze-picker">
      <p className="word-cloze-picker__instructions">
        {t('点选句中的单词，再设为空。可选多个词分别挖空；连续词可合并为一个短语空。')}
      </p>
      <div className="word-cloze-picker__sentence" role="group" aria-label={t('逐词选择挖空')}>
        {tokens.map((token) => {
          if (!token.isWordLike) return <Fragment key={token.index}>{token.segment}</Fragment>;
          const existing = overlaps(token.index, token.index + token.segment.length);
          return (
            <button
              key={token.index}
              type="button"
              className={'word-cloze-picker__word' + (existing ? ' is-blank' : '')}
              aria-pressed={selected.has(token.index)}
              disabled={disabled || existing}
              data-tooltip={existing ? t('已是挖空，可在下方移除') : undefined}
              data-word-start={token.index}
              onClick={() =>
                setSelected((current) => {
                  const next = new Set(current);
                  if (next.has(token.index)) next.delete(token.index);
                  else next.add(token.index);
                  return next;
                })
              }
            >
              {token.segment}
            </button>
          );
        })}
      </div>
      <div className="word-cloze-picker__actions">
        <button
          type="button"
          className="button button--primary button--small"
          disabled={disabled || !chosen.length}
          onClick={() => add(false)}
        >
          {t('所选词分别挖空')}
          {chosen.length ? t('（{0}）', ' ({0})', [chosen.length]) : ''}
        </button>
        <button
          type="button"
          className="button button--outline button--small"
          disabled={disabled || !contiguous}
          onClick={() => add(true)}
        >
          {t('合并为短语空')}
        </button>
        {chosen.length ? (
          <button type="button" className="text-link" onClick={() => setSelected(new Set())}>
            {t('清除选择')}
          </button>
        ) : null}
      </div>
      {blanks.length ? (
        <p className="word-cloze-picker__legend">{t('带虚线的词已挖空；可在下方预览和移除。')}</p>
      ) : null}
    </div>
  );
}
