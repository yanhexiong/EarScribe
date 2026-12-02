import { useShortcutOverrides, useWindowShortcuts } from '../lib/shortcut-settings';
import { actionShortcuts } from '../lib/shortcuts';
import { StudioSelect, StudioOption } from '../components/studio-select';
import { ArrowRight, Check, Pause, Play, RotateCcw, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type {
  DueReviewItem,
  LearningItem,
  ReviewCue,
  ReviewRating,
  SubmitReviewAnswerResult,
} from '@listening/contracts';
import { useApi } from '../api/context';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback';
import { PageHeading } from '../components/page-heading';
import { formatDate, formatDuration } from '../lib/format';
import { playbackRange } from '../lib/playback-range';
import { BlankWordSlots } from '../components/BlankWordSlots';
import './reviews-audio.css';
import { useAudioRegions } from '../lib/use-audio-regions';
import { AudioPlaybackPolicy } from '../components/audio-playback-policy';
import { useLanguage } from '../i18n/context';
import { TtsPlaybackButton } from '../components/tts-actions';
import type { ServiceSettings } from '../api/types';
import { reviewBatchOptions } from '../lib/study-preferences';

type ReviewView = DueReviewItem & { mediaId?: string; materialId?: string; targetText?: string };
const ratingOptions: Array<{ value: ReviewRating; label: string; help: string }> = [
  { value: 'again', label: '忘记', help: '很快再复习' },
  { value: 'hard', label: '困难', help: '间隔较短' },
  { value: 'good', label: '记住', help: '按计划复习' },
  { value: 'easy', label: '轻松', help: '间隔更长' },
];

export function ReviewsPage() {
  const api = useApi();
  const { t, locale } = useLanguage();
  const [searchParams] = useSearchParams();
  const audioRef = useRef<HTMLAudioElement>(null);
  const shortcuts = useShortcutOverrides();
  const cuePlaybackEndRef = useRef<number | null>(null);
  const boundaryFrameRef = useRef<number | null>(null);
  const [items, setItems] = useState<ReviewView[]>([]);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState<SubmitReviewAnswerResult | null>(null);
  const [suggestedRating, setSuggestedRating] = useState<ReviewRating>('good');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [playState, setPlayState] = useState(false);
  const [audioError, setAudioError] = useState('');
  const [speed, setSpeed] = useState(1);
  const [batchSize, setBatchSize] = useState(20);
  const [savingBatch, setSavingBatch] = useState(false);
  const [playerMode, setPlayerMode] = useState<'full' | 'segment'>('full');
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [audioDuration, setAudioDuration] = useState<{
    cardId: string;
    milliseconds: number;
  } | null>(null);
  const [selectedCue, setSelectedCue] = useState<{
    id: string;
    startMs: number;
    endMs: number;
  } | null>(null);
  const requestedCards = searchParams.get('cards') || '';

  async function load(updated?: ServiceSettings) {
    setLoading(true);
    setError('');
    try {
      const settings = updated ?? (await api.getSettings().catch(() => null));
      const limit = settings?.preferences.reviewBatchSize ?? 20;
      setBatchSize(limit);
      const requestedCardIds = requestedCards
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
      const due = await api.getDueReviews(
        requestedCardIds.length ? Math.min(100, Math.max(limit, requestedCardIds.length)) : limit,
        requestedCardIds.length ? requestedCardIds : undefined,
      );
      const nextItems: ReviewView[] = due.map((item) =>
        item.pendingReview ? { ...item, targetText: item.pendingReview.expectedAnswer } : item,
      );
      const pendingIndex = nextItems.findIndex((item) => item.pendingReview);
      const nextIndex = pendingIndex >= 0 ? pendingIndex : 0;
      const pendingReview = nextItems[nextIndex]?.pendingReview;
      setItems(nextItems);
      setSpeed(settings?.preferences.playbackRate ?? 1);
      setIndex(nextIndex);
      setAnswer(pendingReview?.attempt.answer ?? '');
      setSuggestedRating(pendingReview?.attempt.suggestedRating ?? 'good');
      setResult(
        pendingReview
          ? {
              reviewAttempt: pendingReview.attempt,
              observation: null,
              errorGroups: [],
              idempotentReplay: false,
            }
          : null,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '复习队列暂时无法加载');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [api, requestedCards]);

  async function updateBatchSize(value: number) {
    setSavingBatch(true);
    setError('');
    try {
      await load(await api.updateSettings({ preferences: { reviewBatchSize: value } }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '复习批量设置保存失败。');
    } finally {
      setSavingBatch(false);
    }
  }

  const current = items[index];
  const durationMs =
    current && audioDuration?.cardId === current.card.id ? audioDuration.milliseconds : null;
  const segmentRange = current ? playbackRange(current.segment) : null;
  const segmentStartMs = segmentRange?.startMs ?? null;
  const segmentEndMs = segmentRange?.endMs ?? null;
  const hasSegmentRange =
    segmentStartMs !== null && segmentEndMs !== null && segmentEndMs > segmentStartMs;
  const scopedSegmentEndMs =
    hasSegmentRange && durationMs !== null ? Math.min(segmentEndMs, durationMs) : segmentEndMs;
  const canUseSegmentRange =
    hasSegmentRange && scopedSegmentEndMs !== null && segmentStartMs < scopedSegmentEndMs;
  const scopeStartMs =
    playerMode === 'segment' && canUseSegmentRange && segmentStartMs !== null ? segmentStartMs : 0;
  const scopeEndMs =
    playerMode === 'segment' && canUseSegmentRange && scopedSegmentEndMs !== null
      ? scopedSegmentEndMs
      : durationMs;
  const mediaId = current?.mediaId;
  const playbackPolicy = useAudioRegions(mediaId);
  const clozeText = current?.segment.clozeText || '';
  const blankId = current?.targetBlank.id;
  const cues = current?.cues ?? [];

  useEffect(() => {
    setAudioError('');
    audioRef.current?.pause();
    setPlayState(false);
    setCurrentTimeMs(0);
    setSelectedCue(null);
    clearPlaybackBoundary();
    setPlayerMode(hasSegmentRange ? 'segment' : 'full');
    if (current?.pendingReview) {
      setAnswer(current.pendingReview.attempt.answer);
      setSuggestedRating(current.pendingReview.attempt.suggestedRating);
      setResult({
        reviewAttempt: current.pendingReview.attempt,
        observation: null,
        errorGroups: [],
        idempotentReplay: false,
      });
    } else {
      setAnswer('');
      setResult(null);
    }
  }, [current?.card.id, hasSegmentRange]);

  useEffect(() => {
    if (!canUseSegmentRange && playerMode === 'segment') setPlayerMode('full');
  }, [canUseSegmentRange, playerMode]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed]);

  useEffect(() => () => cancelBoundaryFrame(), []);

  function cancelBoundaryFrame() {
    if (boundaryFrameRef.current !== null) cancelAnimationFrame(boundaryFrameRef.current);
    boundaryFrameRef.current = null;
  }

  function monitorPlaybackBoundary(endMs: number | null) {
    cancelBoundaryFrame();
    cuePlaybackEndRef.current = endMs;
    if (endMs === null) return;

    const checkBoundary = () => {
      boundaryFrameRef.current = null;
      const audio = audioRef.current;
      if (!audio || audio.paused || cuePlaybackEndRef.current !== endMs) return;
      if (audio.currentTime * 1000 >= endMs) {
        audio.pause();
        audio.currentTime = endMs / 1000;
        setCurrentTimeMs(endMs);
        cuePlaybackEndRef.current = null;
        setPlayState(false);
        return;
      }
      boundaryFrameRef.current = requestAnimationFrame(checkBoundary);
    };

    boundaryFrameRef.current = requestAnimationFrame(checkBoundary);
  }

  function clearPlaybackBoundary() {
    monitorPlaybackBoundary(null);
  }

  function startPlayback() {
    const audio = audioRef.current;
    if (!audio) {
      setAudioError('这张复习卡没有可播放的音频。');
      return;
    }
    setAudioError('');
    audio.playbackRate = speed;
    const startMs = selectedCue?.startMs ?? scopeStartMs;
    const stopAtMs = selectedCue?.endMs ?? (playerMode === 'segment' ? scopeEndMs : null);
    if (
      audio.currentTime * 1000 < scopeStartMs ||
      (stopAtMs !== null && audio.currentTime * 1000 >= stopAtMs)
    ) {
      audio.currentTime = startMs / 1000;
      setCurrentTimeMs(startMs);
    }
    monitorPlaybackBoundary(stopAtMs);
    void audio
      .play()
      .then(() => {
        setPlayState(true);
        monitorPlaybackBoundary(stopAtMs);
      })
      .catch(() => {
        clearPlaybackBoundary();
        setAudioError('浏览器无法播放这段音频。');
      });
  }

  function playAudio(replay = false) {
    const audio = audioRef.current;
    if (!audio) {
      setAudioError('这张复习卡没有可播放的音频。');
      return;
    }
    if (!replay && !audio.paused) {
      audio.pause();
      setPlayState(false);
      return;
    }
    if (replay) {
      const startMs = selectedCue?.startMs ?? scopeStartMs;
      audio.currentTime = startMs / 1000;
      setCurrentTimeMs(startMs);
    }
    startPlayback();
  }

  function playCue(cue: ReviewCue) {
    const audio = audioRef.current;
    const range = playbackRange(cue);
    if (!audio || !range) return;
    const startMs = Math.max(0, range.startMs);
    const endMs = durationMs === null ? range.endMs : Math.min(range.endMs, durationMs);
    if (endMs <= startMs) return;
    audio.pause();
    audio.currentTime = startMs / 1000;
    audio.playbackRate = speed;
    setCurrentTimeMs(startMs);
    setSelectedCue({ id: cue.id, startMs, endMs });
    monitorPlaybackBoundary(endMs);
    setAudioError('');
    void audio
      .play()
      .then(() => {
        setPlayState(true);
        monitorPlaybackBoundary(endMs);
      })
      .catch(() => {
        clearPlaybackBoundary();
        setAudioError('浏览器无法播放这段音频。');
      });
  }

  function seekAudio(valueMs: number) {
    const audio = audioRef.current;
    if (!audio || durationMs === null) return;
    const max = scopeEndMs === null ? durationMs : Math.min(scopeEndMs, durationMs);
    const next = Math.min(max, Math.max(scopeStartMs, valueMs));
    const wasPlaying = !audio.paused;
    audio.currentTime = next / 1000;
    setCurrentTimeMs(next);
    setSelectedCue(null);
    clearPlaybackBoundary();
    if (wasPlaying && playerMode === 'segment' && scopeEndMs !== null)
      monitorPlaybackBoundary(scopeEndMs);
  }

  function changePlayerMode(mode: 'full' | 'segment') {
    if (mode === 'segment' && !canUseSegmentRange) return;
    const audio = audioRef.current;
    audio?.pause();
    setPlayState(false);
    setPlayerMode(mode);
    setSelectedCue(null);
    clearPlaybackBoundary();
    const startMs =
      mode === 'segment' && canUseSegmentRange && segmentStartMs !== null ? segmentStartMs : 0;
    if (audio) audio.currentTime = startMs / 1000;
    setCurrentTimeMs(startMs);
  }

  async function submit(skipped = false) {
    if (!current || result) return;
    if (!skipped && !answer.trim()) {
      setError('请先填写答案，或选择跳过。');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const response = await api.submitReviewAnswer(current.card.id, {
        expectedCardVersion: current.card.version,
        submissionId: crypto.randomUUID(),
        answer: answer.trim(),
        skipped,
      });
      setResult(response);
      setSuggestedRating(response.reviewAttempt.suggestedRating);
      try {
        const learningItems = await api.getLearningItems();
        const target = learningItems.find(
          (item: LearningItem) => item.id === current.learningItemId,
        )?.targetText;
        if (target)
          setItems((existing) =>
            existing.map((item, itemIndex) =>
              itemIndex === index ? { ...item, targetText: target } : item,
            ),
          );
      } catch {
        setAudioError('答案详情暂时无法读取，复习结果已保存。');
      }
      if (audioRef.current) audioRef.current.pause();
      setPlayState(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '提交复习答案失败');
    } finally {
      setBusy(false);
    }
  }

  async function grade(rating: ReviewRating) {
    if (!current || !result) return;
    setBusy(true);
    setError('');
    try {
      await api.gradeReview(current.card.id, {
        reviewAttemptId: result.reviewAttempt.id,
        expectedCardVersion: current.card.version,
        submissionId: crypto.randomUUID(),
        rating,
      });
      setNotice('已保存本次复习。');
      setIndex((value) => value + 1);
      setAnswer('');
      setResult(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '复习等级保存失败');
    } finally {
      setBusy(false);
    }
  }

  useWindowShortcuts({
    ...(mediaId
      ? {
          'review.playToggle': () => playAudio(),
          'review.replay': () => playAudio(true),
        }
      : {}),
    ...(result && !busy && current
      ? {
          'review.again': () => void grade('again'),
          'review.hard': () => void grade('hard'),
          'review.good': () => void grade('good'),
          'review.easy': () => void grade('easy'),
        }
      : {}),
  });

  function renderCloze(value = clozeText, hiddenWordCount = current?.targetBlank.wordCount ?? 1) {
    if (!blankId) return value;
    const marker = '{{blank:' + blankId + '}}';
    const split = value.split(marker);
    if (split.length < 2) return value;
    return (
      <>
        {split[0]}
        <BlankWordSlots
          wordCount={hiddenWordCount}
          className="blank-word-slots--review"
          accessibleLabel={t('目标词或短语，共 {0} 个词', 'Target word or phrase, {0} words', [
            hiddenWordCount,
          ])}
        >
          {result ? current.targetText || t('答案详情暂不可用') : null}
        </BlankWordSlots>
        {split.slice(1).join(marker)}
      </>
    );
  }

  if (loading) return <LoadingState label={t('正在整理到期卡片')} />;
  const batchSelector = (
    <label className="review-batch-size">
      <span>{t('每批数量', 'Cards per batch')}</span>
      <StudioSelect
        value={batchSize}
        disabled={busy || savingBatch}
        onValueChange={(selectedValue) => void updateBatchSize(Number(selectedValue))}
      >
        {reviewBatchOptions(batchSize).map((size) => (
          <StudioOption key={size} value={size}>
            {t('{0} 张', '{0} cards', [size])}
          </StudioOption>
        ))}
      </StudioSelect>
    </label>
  );
  if (error && !items.length)
    return (
      <div className="page-stack">
        <PageHeading title={t('复习队列')} actions={batchSelector} />
        <ErrorState message={t(error)} onRetry={() => void load()} />
      </div>
    );
  if (!items.length) {
    return (
      <div className="page-stack">
        <PageHeading
          title={t('复习队列')}
          description={t('按声音和原句重新回忆表达。提交后再看答案并选择复习等级。')}
          actions={batchSelector}
        />
        <EmptyState
          icon={Check}
          title={t('目前没有到期卡片')}
          description={t('新的错空与收藏会进入学习记录，到期后出现在这里。')}
          action={
            <button className="button button--outline" onClick={() => void load()}>
              <RotateCcw size={15} />
              {t('重新检查队列')}
            </button>
          }
        />
      </div>
    );
  }

  return (
    <div className="page-stack">
      <PageHeading
        title={t('复习队列')}
        description={t('先听原句，再写下目标表达。提交后查看反馈并确认间隔等级。')}
        actions={
          <>
            {batchSelector}
            <span className="queue-counter">
              {index + 1 > items.length ? items.length : index + 1}
              <i>/</i>
              {items.length}
            </span>
          </>
        }
      />
      {error ? <ErrorState message={t(error)} /> : null}
      {notice ? <div className="notice notice--success">{t(notice)}</div> : null}
      {current ? (
        <section className="review-workbench">
          <div className="review-progress">
            <span style={{ width: Math.min(100, (index / items.length) * 100) + '%' }} />
          </div>
          <div className="review-card-topline">
            <span className="review-source">{current.materialTitle || t('原句复习')}</span>
            <span className="review-due">
              {t('到期于 {0}', 'Due {0}', [
                formatDate(current.card.dueAt, { year: 'numeric' }, locale),
              ])}
            </span>
          </div>
          {mediaId ? (
            <div className="review-audio-player">
              <div className="review-listen-row">
                <button
                  className={'listen-orb' + (playState ? ' is-playing' : '')}
                  onClick={() => playAudio()}
                  aria-label={playState ? t('暂停原句') : t('播放原句')}
                  disabled={!mediaId}
                >
                  {playState ? <Pause size={20} /> : <Play size={20} />}
                </button>
                <div className="listen-copy">
                  <strong>{playState ? t('正在播放原句') : t('先听这段原句')}</strong>
                  <span>{t('目标内容暂时隐藏，提交后显示。')}</span>
                </div>
                <button
                  className="icon-button"
                  data-tooltip={t('重播当前范围')}
                  aria-label={t('重播当前范围')}
                  onClick={() => playAudio(true)}
                  disabled={!mediaId}
                >
                  <RotateCcw size={17} />
                </button>
                <label className="review-speed-select" data-tooltip={t('播放速度')}>
                  <Volume2 size={15} />
                  <StudioSelect
                    value={speed}
                    onValueChange={(selectedValue) => {
                      const value = Number(selectedValue);
                      setSpeed(value);
                      if (audioRef.current) audioRef.current.playbackRate = value;
                    }}
                    aria-label={t('播放速度')}
                    disabled={!mediaId}
                  >
                    {[0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3].map((value) => (
                      <StudioOption value={value} key={value}>
                        {value.toFixed(1)}×
                      </StudioOption>
                    ))}
                  </StudioSelect>
                </label>
              </div>
              <div className="review-player-modes" role="group" aria-label={t('播放范围')}>
                <button
                  type="button"
                  className={playerMode === 'full' ? 'is-active' : ''}
                  aria-pressed={playerMode === 'full'}
                  disabled={!mediaId}
                  onClick={() => changePlayerMode('full')}
                >
                  {t('完整录音')}
                </button>
                <button
                  type="button"
                  className={playerMode === 'segment' ? 'is-active' : ''}
                  aria-pressed={playerMode === 'segment'}
                  disabled={!mediaId || !canUseSegmentRange}
                  data-tooltip={
                    canUseSegmentRange
                      ? t('播放当前句子范围')
                      : t('当前句子的音频时间尚未对齐，请使用完整录音或先完成材料对齐')
                  }
                  onClick={() => changePlayerMode('segment')}
                >
                  {t('当前句子')}
                </button>
              </div>
              <p className="review-player-shortcuts" aria-label={t('复习播放快捷键')}>
                <kbd>{actionShortcuts('review.playToggle', shortcuts)}</kbd>
                {t(' 播放 / 暂停 ')}
                <span aria-hidden="true">·</span>{' '}
                <kbd>{actionShortcuts('review.replay', shortcuts)}</kbd>
                {t(' 重听')}
              </p>
              <div className="review-seek-row">
                <span className="review-time" aria-live="off">
                  {formatDuration(currentTimeMs)}
                </span>
                <input
                  type="range"
                  min={scopeStartMs}
                  max={scopeEndMs ?? durationMs ?? 0}
                  step={50}
                  value={Math.min(
                    scopeEndMs ?? durationMs ?? 0,
                    Math.max(scopeStartMs, currentTimeMs),
                  )}
                  aria-label={t('音频进度')}
                  aria-valuetext={
                    formatDuration(currentTimeMs) + ' / ' + formatDuration(scopeEndMs ?? durationMs)
                  }
                  disabled={
                    !mediaId || durationMs === null || (scopeEndMs ?? durationMs) <= scopeStartMs
                  }
                  onChange={(event) => seekAudio(Number(event.target.value))}
                />
                <span className="review-time">{formatDuration(scopeEndMs ?? durationMs)}</span>
              </div>
              <AudioPlaybackPolicy policy={playbackPolicy} />
              <audio
                key={current.card.id}
                ref={audioRef}
                className="visually-hidden"
                preload="metadata"
                src={mediaId ? api.getMediaUrl(mediaId) : undefined}
                onLoadedMetadata={(event) => {
                  const duration = event.currentTarget.duration;
                  if (current && Number.isFinite(duration) && duration >= 0)
                    setAudioDuration({ cardId: current.card.id, milliseconds: duration * 1000 });
                  setCurrentTimeMs(event.currentTarget.currentTime * 1000);
                }}
                onTimeUpdate={(event) => {
                  if (
                    playbackPolicy.apply(
                      event.currentTarget,
                      cuePlaybackEndRef.current ??
                        (playerMode === 'segment' ? scopeEndMs : null) ??
                        Infinity,
                      cuePlaybackEndRef.current !== null,
                    )
                  ) {
                    setCurrentTimeMs(event.currentTarget.currentTime * 1000);
                    return;
                  }
                  const timeMs = event.currentTarget.currentTime * 1000;
                  setCurrentTimeMs(timeMs);
                  const stopAtMs =
                    cuePlaybackEndRef.current ?? (playerMode === 'segment' ? scopeEndMs : null);
                  if (stopAtMs !== null && timeMs >= stopAtMs) {
                    event.currentTarget.pause();
                    event.currentTarget.currentTime = stopAtMs / 1000;
                    setCurrentTimeMs(stopAtMs);
                    clearPlaybackBoundary();
                    setPlayState(false);
                  }
                }}
                onEnded={(event) => {
                  setCurrentTimeMs(event.currentTarget.currentTime * 1000);
                  clearPlaybackBoundary();
                  setPlayState(false);
                }}
                onPause={() => {
                  cancelBoundaryFrame();
                  setPlayState(false);
                }}
              />
            </div>
          ) : (
            <TtsPlaybackButton
              key={current.card.id}
              label={t('TTS 朗读原句', 'Read original sentence aloud')}
              request={(signal) => api.speakReview(current.card.id, signal)}
            />
          )}
          {audioError ? <div className="inline-error">{t(audioError)}</div> : null}
          <div className="review-cue-list" aria-label={t('按句子回听')}>
            {cues.length ? (
              cues.map((cue, cueIndex) => {
                const canPlayCue =
                  Boolean(mediaId) &&
                  cue.timeStartMs !== null &&
                  cue.timeEndMs !== null &&
                  cue.timeEndMs > cue.timeStartMs &&
                  (durationMs === null || cue.timeStartMs < durationMs);
                const containsTarget = Boolean(
                  blankId && cue.clozeText.includes('{{blank:' + blankId + '}}'),
                );
                return (
                  <div
                    key={cue.id}
                    className={
                      'review-cue' +
                      (selectedCue?.id === cue.id ? ' is-active' : '') +
                      (containsTarget ? ' review-cue--target' : '')
                    }
                    aria-current={containsTarget ? 'true' : undefined}
                  >
                    <span className="review-cue-index">{cueIndex + 1}</span>
                    <span className="review-cue-text">
                      {renderCloze(
                        cue.clozeText,
                        cue.hiddenWordCount || current.targetBlank.wordCount,
                      )}
                    </span>
                    <span className="review-cue-meta">
                      {containsTarget ? (
                        <strong className="review-cue-target-label">{t('目标句')}</strong>
                      ) : null}
                      <span className="review-cue-timing">
                        {cue.timing === 'aligned'
                          ? t('词级对齐')
                          : cue.timing === 'segment'
                            ? t('句子范围')
                            : t('未对齐')}
                      </span>
                      {cue.timeStartMs !== null && cue.timeEndMs !== null ? (
                        <small>
                          {formatDuration(cue.timeStartMs)}–{formatDuration(cue.timeEndMs)}
                        </small>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className="button button--outline review-cue-play"
                      disabled={!canPlayCue}
                      data-tooltip={
                        canPlayCue
                          ? t('播放此句')
                          : t('此句时间尚未对齐。请到材料编辑器完成音频文字对齐。')
                      }
                      aria-label={
                        canPlayCue
                          ? t('播放第 {0} 句', undefined, [cueIndex + 1])
                          : t('第 {0} 句尚未完成时间对齐', undefined, [cueIndex + 1])
                      }
                      onClick={() => playCue(cue)}
                    >
                      <Play size={15} />
                      {canPlayCue ? t('播放') : t('未对齐')}
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="review-sentence">{renderCloze()}</div>
            )}
          </div>
          {cues.some((cue) => cue.alignmentExpired) ? (
            <div className="review-alignment-note" role="alert">
              <span>
                {t('这部分对齐结果已过期，需要重新对齐。')}
                {cues.every((cue) => cue.timing === 'unavailable')
                  ? t('当前无法单句播放。')
                  : t('当前按句子范围播放。')}
              </span>
              {current.materialId ? (
                <a
                  href={
                    '/materials/' + current.materialId + '/edit?step=transcript&review=alignment'
                  }
                >
                  {t('重新对齐')}
                  <ArrowRight size={14} />
                </a>
              ) : null}
            </div>
          ) : cues.some((cue) => cue.timing === 'unavailable') ? (
            <div className="review-alignment-note">
              <span>{t('未对齐句子无法单独播放；可以播放完整录音。')}</span>
              {current.materialId ? (
                <a href={'/materials/' + current.materialId + '/edit'}>
                  {t('在材料编辑器中对齐音频文字')}
                  <ArrowRight size={14} />
                </a>
              ) : null}
            </div>
          ) : null}
          {!result ? (
            <form
              className="review-answer-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <label className="visually-hidden" htmlFor="review-answer">
                {t('输入听到的词或短语')}
              </label>
              <input
                id="review-answer"
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                placeholder={t('输入听到的词或短语')}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
              />
              <button className="button button--primary" type="submit" disabled={busy}>
                {busy ? t('提交中…') : t('提交答案')}
                <ArrowRight size={16} />
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => void submit(true)}
                disabled={busy}
              >
                {t('跳过')}
              </button>
            </form>
          ) : (
            <div
              className={
                'review-result' +
                (result.reviewAttempt.isCorrect
                  ? ' review-result--correct'
                  : ' review-result--wrong')
              }
            >
              <div className="review-feedback">
                <span className="feedback-mark">
                  {result.reviewAttempt.isCorrect ? <Check size={18} /> : <XIcon />}
                </span>
                <div>
                  <strong>
                    {result.reviewAttempt.isCorrect ? t('答对了') : t('这次没有答对')}
                  </strong>
                  <p>
                    {t('你的答案：')}
                    {answer.trim() || t('留空')}
                    <span> · </span>
                    {t('原句答案：')}
                    <b>{current.targetText || t('答案详情暂不可用')}</b>
                  </p>
                </div>
              </div>
              <div className="rating-title">{t('这次回忆起来有多轻松？')}</div>
              <p className="review-rating-shortcuts">
                {ratingOptions.map((option) => {
                  const keys = actionShortcuts(`review.${option.value}`, shortcuts);
                  return keys ? (
                    <span key={option.value}>
                      <kbd>{keys}</kbd> {t(option.label)}{' '}
                    </span>
                  ) : null;
                })}
              </p>
              <div className="rating-options">
                {ratingOptions.map((option) => (
                  <button
                    key={option.value}
                    className={
                      'rating-option' +
                      (suggestedRating === option.value ? ' rating-option--suggested' : '')
                    }
                    onClick={() => setSuggestedRating(option.value)}
                  >
                    <strong>{t(option.label)}</strong>
                    <small>{t(option.help)}</small>
                  </button>
                ))}
              </div>
              <button
                className="button button--primary review-confirm"
                onClick={() => void grade(suggestedRating)}
                disabled={busy}
              >
                {busy ? t('保存中…') : t('确认并继续')}
                <ArrowRight size={16} />
              </button>
            </div>
          )}
          <div className="review-footnote">
            {t('独立复习结果会记录在历史中；订正不算新的独立答对。')}
          </div>
        </section>
      ) : (
        <EmptyState
          icon={Check}
          title={t('本批复习已完成')}
          description={t('已到期的卡片都完成了。新的到期内容会继续保留在队列中。')}
          action={
            <button className="button button--outline" onClick={() => void load()}>
              <RotateCcw size={15} />
              {t('检查新增卡片')}
            </button>
          }
        />
      )}
    </div>
  );
}

function XIcon() {
  return <span aria-hidden="true">×</span>;
}
