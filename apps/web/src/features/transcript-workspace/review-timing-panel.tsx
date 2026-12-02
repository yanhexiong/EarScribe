import { StudioSelect, StudioOption } from '../../components/studio-select';
import { useCopy } from '../../i18n/context';
import { Circle, Pause, Play, X } from 'lucide-react';
import type { RefObject } from 'react';
import { formatReviewTime } from './review-logic';
import { LATENCY_CHOICES, type TimingPreferences } from './review-timing';
import './review-timing-panel.css';

export interface TimingLine {
  id: string;
  text: string;
  startMs: number | null;
  endMs: number | null;
}

function timeRange(line: TimingLine) {
  if (line.startMs == null && line.endMs == null) return '未打时间';
  return `${formatReviewTime(line.startMs)} – ${formatReviewTime(line.endMs)}`;
}

function Line({ line, label, current }: { line: TimingLine; label: string; current?: boolean }) {
  const t = useCopy();
  return (
    <li
      className={'review-timing-panel__line' + (current ? ' is-current' : '')}
      aria-current={current ? 'true' : undefined}
    >
      <span className="review-timing-panel__label">{label}</span>
      <span className="review-timing-panel__text" data-tooltip={line.text}>
        {line.text}
      </span>
      <span className="review-timing-panel__time">{t(timeRange(line))}</span>
    </li>
  );
}

/** Takes the editor band while timing: the sentence to time, its neighbours and the keys. */
export function ReviewTimingPanel({
  panelRef,
  previous,
  current,
  next,
  index,
  total,
  timed,
  holdStartMs,
  playing,
  preferences,
  onPreferencesChange,
  onTogglePlayback,
  onExit,
}: {
  panelRef: RefObject<HTMLElement | null>;
  previous: TimingLine | null;
  current: TimingLine | null;
  next: TimingLine | null;
  index: number;
  total: number;
  timed: number;
  /** Where the held press started, while J is down. */
  holdStartMs: number | null;
  playing: boolean;
  preferences: TimingPreferences;
  onPreferencesChange: (preferences: TimingPreferences) => void;
  onTogglePlayback: () => void;
  onExit: () => void;
}) {
  const t = useCopy();
  const hold = preferences.mode === 'hold';
  return (
    <section
      ref={panelRef}
      className="review-timing-panel"
      aria-label={t('手动打轴')}
      tabIndex={-1}
      data-holding={holdStartMs != null || undefined}
    >
      <div className="review-timing-panel__top">
        <div className="review-timing-panel__heading">
          <h2>{t('手动打轴')}</h2>
          <span className="review-timing-panel__progress">
            {index >= 0
              ? t('第 {0} / {1} 句', undefined, [index + 1, total])
              : t('共 {0} 句', undefined, [total])}
            {t(' · 已有时间 {0} 句', undefined, [timed])}
          </span>
        </div>
        <div className="review-timing-panel__controls">
          <fieldset className="review-timing-panel__mode">
            <legend className="visually-hidden">{t('打轴方式')}</legend>
            <label>
              <input
                type="radio"
                name="review-timing-mode"
                checked={hold}
                onChange={() => onPreferencesChange({ ...preferences, mode: 'hold' })}
              />
              {t('按住 J')}
            </label>
            <label>
              <input
                type="radio"
                name="review-timing-mode"
                checked={!hold}
                onChange={() => onPreferencesChange({ ...preferences, mode: 'tap' })}
              />
              {t('点按 J')}
            </label>
          </fieldset>
          <label className="review-timing-panel__latency">
            {t('反应补偿')}
            <StudioSelect
              value={preferences.latencyMs}
              onValueChange={(selectedValue) =>
                onPreferencesChange({ ...preferences, latencyMs: Number(selectedValue) })
              }
            >
              {LATENCY_CHOICES.map((value) => (
                <StudioOption key={value} value={value}>
                  {value ? t('提前 {0} 秒', undefined, [(value / 1000).toFixed(1)]) : t('不补偿')}
                </StudioOption>
              ))}
            </StudioSelect>
          </label>
          <button
            type="button"
            className="button button--outline button--small"
            onClick={onTogglePlayback}
          >
            {playing ? (
              <Pause size={14} aria-hidden="true" />
            ) : (
              <Play size={14} aria-hidden="true" />
            )}
            {playing ? t('暂停') : t('播放')}
          </button>
          <button type="button" className="button button--quiet button--small" onClick={onExit}>
            <X size={14} aria-hidden="true" />
            {t(' 退出打轴')}
          </button>
        </div>
      </div>
      <ol className="review-timing-panel__lines">
        {previous ? <Line line={previous} label={t('上一句')} /> : null}
        {current ? (
          <li
            className="review-timing-panel__line is-current"
            aria-current="true"
            data-testid="review-timing-current"
          >
            <span className="review-timing-panel__label">
              {holdStartMs != null ? (
                <>
                  <Circle size={9} fill="currentColor" aria-hidden="true" />
                  {t(' 计时中')}
                </>
              ) : (
                t('待打 ▸')
              )}
            </span>
            <span className="review-timing-panel__text" data-tooltip={current.text}>
              {current.text}
            </span>
            <span className="review-timing-panel__time">
              {holdStartMs != null
                ? t('{0} – 松开结束', undefined, [formatReviewTime(holdStartMs)])
                : t(timeRange(current))}
            </span>
          </li>
        ) : (
          <li className="review-timing-panel__line">
            <span className="review-timing-panel__text">
              {t('这句不参与打轴，请在句子表里选别的句子。')}
            </span>
          </li>
        )}
        {next ? <Line line={next} label={t('下一句')} /> : null}
      </ol>
      <p className="review-timing-panel__keys">
        {hold ? (
          <span>
            {t('这句开口时按下 ')}
            <kbd>J</kbd>
            {t('，说完松开，自动换到下一句。')}
          </span>
        ) : (
          <span>
            {t('每句开口时点一下 ')}
            <kbd>J</kbd>
            {t('，同时结束上一句；句间有停顿时，上一句说完先按 ')}
            <kbd>K</kbd>
            {t('。', '.')}
          </span>
        )}
        <span>
          <kbd>Space</kbd>
          {t(' 播放/暂停 · ')}
          <kbd>Backspace</kbd>
          {t(' 退回上一句重打 · ')}
          <kbd>Ctrl+Z</kbd>
          {t(' 撤销 · ')}
          <kbd>Esc</kbd>
          {t(' 退出')}
        </span>
      </p>
    </section>
  );
}
