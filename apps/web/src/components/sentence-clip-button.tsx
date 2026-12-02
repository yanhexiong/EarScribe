import { useCopy } from '../i18n/context';
import { Play, Square } from 'lucide-react';
import { formatReviewTime } from '../features/transcript-workspace/review-logic';
import './sentence-clip-button.css';

export interface SentenceClipRange {
  startMs: number;
  endMs: number;
}

export function SentenceClipButton({
  audioAvailable,
  sentenceNumber,
  range,
  playing,
  onToggle,
  disabled = false,
}: {
  audioAvailable: boolean;
  sentenceNumber: number;
  range: SentenceClipRange | null;
  playing: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const t = useCopy();
  if (!audioAvailable) return null;
  if (!range)
    return (
      <span
        className="sentence-clip-button__untimed"
        data-tooltip={t('请先在第一阶段校对并对齐本句时间范围。')}
      >
        {t('没有音频时间')}
      </span>
    );

  const name = playing
    ? t('停止原文第 {0} 句的音频', undefined, [sentenceNumber])
    : t('播放原文第 {0} 句的音频', undefined, [sentenceNumber]);
  return (
    <button
      className={
        'button button--small sentence-clip-button' +
        (playing ? ' button--primary' : ' button--outline')
      }
      type="button"
      aria-label={name}
      aria-pressed={playing}
      disabled={disabled}
      onClick={onToggle}
    >
      {playing ? <Square size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
      <span>{playing ? t('停止') : t('听本句')}</span>
      <time className="sentence-clip-button__range" aria-label={t('本句播放时间范围')}>
        {formatReviewTime(range.startMs)}–{formatReviewTime(range.endMs)}
      </time>
    </button>
  );
}
