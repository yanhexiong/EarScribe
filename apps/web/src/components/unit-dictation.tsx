import { useShortcutOverrides, useWindowShortcuts } from '../lib/shortcut-settings';
import { actionShortcuts, shortcutFromKey } from '../lib/shortcuts';
import { StudioSelect, StudioOption } from './studio-select';
import { useCopy } from '../i18n/context';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  FastForward,
  Headphones,
  Keyboard,
  Pause,
  Play,
  Rewind,
  RotateCcw,
} from 'lucide-react';
import { effectiveShortcuts, type SessionDetail, type ShortcutAction } from '@listening/contracts';
import { BlankWordSlots } from './BlankWordSlots';
import { ErrorState } from './feedback';
import { formatDuration } from '../lib/format';
import { playbackRange, unitPlaybackRange } from '../lib/playback-range';
import './unit-dictation.css';
import { useAudioRegions } from '../lib/use-audio-regions';
import { AudioPlaybackPolicy } from './audio-playback-policy';
import { StudioAudio } from './studio-audio';

interface Props {
  session: SessionDetail;
  mediaUrl?: string;
  mediaId?: string | null;
  audioRef: RefObject<HTMLAudioElement | null>;
  answers: Record<string, string>;
  skippedBlankIds: string[];
  setAnswer: (id: string, answer: string) => void;
  skipBlank: (id: string) => void;
  onSubmit: () => void;
  submitting: boolean;
  saveMessage: string;
  error: string;
  initialSpeed: number;
  onPosition: (positionMs: number) => void;
}

import { readSentenceMode, writeSentenceMode } from '../lib/study-preferences';
const seekStepSeconds = 3;
const dictationRates = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];

/** Sentence boundaries only control replay; submission always covers the whole unit. */
export function UnitDictation(props: Props) {
  const t = useCopy();
  const { session, audioRef, answers } = props;
  const playbackPolicy = useAudioRegions(props.mediaId);
  const segments = session.segments;
  const [audioError, setAudioError] = useState('');
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [speed, setSpeed] = useState(props.initialSpeed);
  const [mode, setMode] = useState<'unit' | 'original' | 'sentence'>('unit');
  const playbackMode = useRef(mode);
  const [activeSentence, setActiveSentence] = useState<string | null>(null);
  const [loop, setLoop] = useState(false);
  const [sentenceMode, setSentenceMode] = useState(readSentenceMode);
  const [focusedSentence, setFocusedSentence] = useState<string | null>(null);
  const focusedSentenceRef = useRef<string | null>(null);
  const unitRange = unitPlaybackRange(segments);
  const startMs = unitRange?.startMs ?? 0;
  const endMs = unitRange?.endMs ?? 0;
  const range = useRef({ start: startMs / 1000, end: endMs > 0 ? endMs / 1000 : Infinity });
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const submitRef = useRef<HTMLButtonElement>(null);
  const submitConfirmationRef = useRef<HTMLDialogElement>(null);
  const [confirmUnanswered, setConfirmUnanswered] = useState(false);
  const submittedIds = new Set(session.attempts.flatMap((a) => a.outcomes.map((o) => o.blankId)));
  const blankOrder = segments.flatMap((segment) =>
    [...segment.clozeText.matchAll(/\{\{blank:([^}]+)\}\}/g)].map((match) => match[1]),
  );
  const orderedBlanks = [...session.blanks].sort(
    (a, b) => blankOrder.indexOf(a.id) - blankOrder.indexOf(b.id),
  );
  const pending = orderedBlanks.filter((b) => !submittedIds.has(b.id));
  const filled = pending.filter((b) => answers[b.id]?.trim()).length;
  const unanswered = pending.length - filled;
  const numbers = new Map(orderedBlanks.map((b, index) => [b.id, index + 1]));
  const segmentOfBlank = new Map(session.blanks.map((b) => [b.id, b.segmentId]));
  const pendingBySegment = (segmentId: string) =>
    pending.filter((b) => segmentOfBlank.get(b.id) === segmentId);

  function changeSentenceMode(next: boolean) {
    setSentenceMode(next);
    writeSentenceMode(next);
  }

  function playSentence(segmentId: string | null | undefined) {
    const segment = segments.find((entry) => entry.id === segmentId);
    const sentence = segment ? playbackRange(segment) : null;
    if (!segment || !sentence) return false;
    void play(sentence.startMs / 1000, sentence.endMs / 1000, 'sentence', segment.id);
    return true;
  }

  function focusSentence(segmentId: string) {
    const first = pendingBySegment(segmentId)[0];
    if (first) inputs.current[first.id]?.focus();
  }

  function currentSentenceId() {
    return focusedSentenceRef.current ?? activeSentence ?? segments[0]?.id ?? null;
  }

  function seekBy(seconds: number) {
    const audio = audioRef.current;
    if (!audio) return;
    const lowerBound = playbackMode.current === 'original' ? 0 : range.current.start;
    const upperBound = Number.isFinite(range.current.end)
      ? range.current.end
      : audio.duration || Number.POSITIVE_INFINITY;
    audio.currentTime = Math.min(upperBound, Math.max(lowerBound, audio.currentTime + seconds));
  }

  function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    const target = currentSentenceId();
    const resumable =
      playbackMode.current === 'sentence' &&
      activeSentence === target &&
      audio.currentTime >= range.current.start &&
      audio.currentTime < range.current.end - 0.05;
    if (sentenceMode && playbackMode.current !== 'original' && !resumable) {
      if (!playSentence(target)) setAudioError('这一句还没有可靠的音频定位，可以播放完整录音。');
      return;
    }
    void audio.play().catch(() => setAudioError('音频暂时无法播放。'));
  }

  function requestSubmit() {
    if (unanswered > 0) setConfirmUnanswered(true);
    else props.onSubmit();
  }

  useEffect(() => {
    const dialog = submitConfirmationRef.current;
    if (!dialog) return;
    if (confirmUnanswered && !dialog.open) dialog.showModal();
    else if (!confirmUnanswered && dialog.open) dialog.close();
  }, [confirmUnanswered]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = speed;
  }, [speed, audioRef]);

  const shortcuts = useShortcutOverrides();
  const blankNavigation = ['dictation.prevBlank', 'dictation.nextBlank', 'dictation.skip'] as const;
  function focusAdjacentBlank(direction: -1 | 1) {
    const index = pending.findIndex((blank) => inputs.current[blank.id] === document.activeElement);
    const target = pending[index + direction];
    if (target) inputs.current[target.id]?.focus();
    else if (direction > 0) submitRef.current?.focus();
    else if (index < 0) inputs.current[pending.at(-1)?.id ?? '']?.focus();
  }

  function skipCurrentBlank() {
    const blank = pending.find((item) => inputs.current[item.id] === document.activeElement);
    if (!blank) return;
    props.skipBlank(blank.id);
    focusAdjacentBlank(1);
  }

  function changeRate(direction: -1 | 1) {
    const options = direction > 0 ? dictationRates : dictationRates.toReversed();
    const next = options.find((rate) => direction * (rate - speed) > 0);
    if (next !== undefined) setSpeed(next);
  }

  useWindowShortcuts(
    {
      ...(props.mediaUrl
        ? {
            'dictation.playToggle': togglePlayback,
            'dictation.replay': () => {
              if (!playSentence(currentSentenceId()))
                setAudioError('这一句还没有可靠的音频定位，可以播放完整录音。');
            },
            'dictation.rewind': () => seekBy(-seekStepSeconds),
            'dictation.forward': () => seekBy(seekStepSeconds),
            'dictation.nextSentence': () => {
              const index = segments.findIndex((segment) => segment.id === currentSentenceId());
              const next = segments[index + 1];
              if (next) {
                focusSentence(next.id);
                playSentence(next.id);
              }
            },
            'dictation.toggleSlow': () => setSpeed((current) => (current === 1 ? 0.8 : 1)),
            'dictation.slower': () => changeRate(-1),
            'dictation.faster': () => changeRate(1),
          }
        : {}),
      'dictation.prevBlank': () => focusAdjacentBlank(-1),
      'dictation.nextBlank': () => focusAdjacentBlank(1),
      'dictation.submit': requestSubmit,
      'dictation.skip': skipCurrentBlank,
    },
    !props.submitting && !confirmUnanswered,
  );

  function shortcutHint(action: ShortcutAction, label: string) {
    const binding = actionShortcuts(action, shortcuts);
    return binding ? (
      <span key={action}>
        <kbd>{binding}</kbd> {label}
      </span>
    ) : null;
  }

  async function play(start: number, end: number, nextMode: typeof mode, sentenceId?: string) {
    const audio = audioRef.current;
    if (!audio || !props.mediaUrl) return;
    setAudioError('');
    range.current = { start, end };
    setMode(nextMode);
    playbackMode.current = nextMode;
    setActiveSentence(sentenceId ?? null);
    audio.currentTime = start;
    audio.playbackRate = speed;
    try {
      await audio.play();
    } catch {
      setAudioError('音频暂时无法播放，请检查材料中的音频文件。');
    }
  }

  function renderSentence(text: string) {
    return text.split(/(\{\{blank:[^}]+\}\})/g).map((part, index) => {
      const id = /^\{\{blank:([^}]+)\}\}$/.exec(part)?.[1];
      if (!id) return part;
      const blank = session.blanks.find((b) => b.id === id);
      if (!blank) return null;
      if (submittedIds.has(id))
        return (
          <span key={id} className="unit-previous-answer">
            {t('已在旧流程提交')}
          </span>
        );
      return (
        <BlankWordSlots
          className="blank-word-slots--dictation"
          key={id + index}
          wordCount={blank.wordCount}
          descriptionId={'words-' + id}
        >
          <input
            className="dictation-input"
            ref={(element) => {
              inputs.current[id] = element;
            }}
            value={answers[id] ?? ''}
            onChange={(event) => props.setAnswer(id, event.target.value)}
            onFocus={() => {
              const segmentId = segmentOfBlank.get(id) ?? null;
              focusedSentenceRef.current = segmentId;
              setFocusedSentence(segmentId);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Tab' && !event.nativeEvent.isComposing) {
                const binding = shortcutFromKey(event);
                const overridden =
                  binding &&
                  blankNavigation.find((action) =>
                    effectiveShortcuts(action, shortcuts).includes(binding),
                  );
                if (overridden) {
                  if (overridden === 'dictation.skip') {
                    event.preventDefault();
                    skipCurrentBlank();
                    return;
                  }
                  const direction = overridden === 'dictation.prevBlank' ? -1 : 1;
                  const index = pending.findIndex((blank) => blank.id === id);
                  if (direction > 0 || index > 0) {
                    event.preventDefault();
                    focusAdjacentBlank(direction);
                  }
                  return;
                }
              }
              if (event.key === 'Enter' && sentenceMode && !event.nativeEvent.isComposing) {
                const segmentId = segmentOfBlank.get(id);
                const inSentence = segmentId ? pendingBySegment(segmentId) : [];
                if (inSentence.at(-1)?.id === id) {
                  event.preventDefault();
                  const index = segments.findIndex((segment) => segment.id === segmentId);
                  const next = segments
                    .slice(index + 1)
                    .find((segment) => pendingBySegment(segment.id).length);
                  if (next) {
                    focusSentence(next.id);
                    playSentence(next.id);
                  } else {
                    submitRef.current?.focus();
                  }
                  return;
                }
              }
              if (
                (event.key === 'Enter' || event.key === 'Tab') &&
                !event.nativeEvent.isComposing
              ) {
                const next =
                  pending[
                    pending.findIndex((b) => b.id === id) +
                      (event.shiftKey && event.key === 'Tab' ? -1 : 1)
                  ];
                if (next) {
                  event.preventDefault();
                  inputs.current[next.id]?.focus();
                } else if (event.key === 'Enter') event.preventDefault();
              }
            }}
            aria-label={t('第 {0} 个空', undefined, [numbers.get(id)])}
            aria-describedby={'words-' + id}
            placeholder={props.skippedBlankIds.includes(id) ? t('已跳过', 'Skipped') : undefined}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={props.submitting}
          />
        </BlankWordSlots>
      );
    });
  }

  return (
    <div className="page-stack unit-practice">
      <div className="practice-topline">
        <Link to="/plan" className="back-link">
          <ArrowLeft size={15} />
          {t('返回每日计划')}
        </Link>
        <span className="practice-save-status" role="status">
          {props.saveMessage || t('修改后自动保存')}
        </span>
      </div>
      <div className="practice-heading">
        <div>
          <h1>{session.exerciseVersion.title}</h1>
          <p>{t('{0} 句，{1} 个空', undefined, [segments.length, session.blanks.length])}</p>
        </div>
        <span className="practice-count">
          <small>{t('已填')}</small>
          {filled}
          <i>/</i>
          {pending.length}
        </span>
      </div>
      {props.error || audioError ? <ErrorState message={t(props.error) || t(audioError)} /> : null}
      <section className="unit-player panel" aria-label={t('单元音频')}>
        <div className="unit-player-actions">
          <div className="unit-player-sources">
            <button
              className="button button--primary"
              disabled={!props.mediaUrl}
              onClick={() => void play(startMs / 1000, endMs > 0 ? endMs / 1000 : Infinity, 'unit')}
            >
              <Headphones size={16} />
              {t('连续播放本单元')}
            </button>
            <button
              className="button button--outline"
              disabled={!props.mediaUrl}
              onClick={() => void play(0, Infinity, 'original')}
            >
              <Play size={15} />
              {t('播放完整原音频')}
            </button>
          </div>
          <div className="unit-player-transport" role="group" aria-label={t('触控音频控制')}>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => seekBy(-seekStepSeconds)}
              disabled={!props.mediaUrl}
              aria-label={t('快退 3 秒')}
            >
              <Rewind size={15} />
              {t('-3 秒')}
            </button>
            <button
              className="button button--tinted"
              type="button"
              onClick={togglePlayback}
              disabled={!props.mediaUrl}
              aria-label={audioPlaying ? t('暂停播放') : t('播放或继续')}
            >
              {audioPlaying ? <Pause size={15} /> : <Play size={15} />}
              {audioPlaying ? t('暂停') : t('播放')}
            </button>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => seekBy(seekStepSeconds)}
              disabled={!props.mediaUrl}
              aria-label={t('快进 3 秒')}
            >
              {t('+3 秒')}
              <FastForward size={15} />
            </button>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => {
                if (!playSentence(currentSentenceId()))
                  setAudioError('这一句还没有可靠的音频定位，可以播放完整录音。');
              }}
              disabled={
                !props.mediaUrl ||
                !segments.some(
                  (segment) => segment.id === currentSentenceId() && playbackRange(segment),
                )
              }
              aria-label={t('重听当前句')}
            >
              <RotateCcw size={15} />
              {t('重听本句')}
            </button>
          </div>
          <div className="unit-player-options">
            <label>
              {t('播放速度')}{' '}
              <StudioSelect
                aria-label={t('播放速度')}
                value={speed}
                onValueChange={(selectedValue) => setSpeed(Number(selectedValue))}
              >
                {dictationRates.map((rate) => (
                  <StudioOption key={rate} value={rate}>
                    {rate}×
                  </StudioOption>
                ))}
              </StudioSelect>
            </label>
            <label
              className="unit-player-mode"
              data-tooltip={t('每句播完自动暂停；填完一句的最后一个空按 Enter，跳到下一句并播放')}
            >
              <input
                className="switch-track"
                type="checkbox"
                checked={sentenceMode}
                onChange={(e) => changeSentenceMode(e.target.checked)}
              />
              {t('逐句模式')}
            </label>
            {mode === 'sentence' ? (
              <label>
                <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
                {t('循环这一句')}
              </label>
            ) : null}
          </div>
        </div>
        <StudioAudio
          ref={audioRef}
          showSpeed={false}
          aria-label={t('音频播放器')}
          src={props.mediaUrl}
          onLoadedMetadata={(event) => {
            const audio = event.currentTarget;
            const saved = session.draft.audioPositionMs / 1000;
            audio.currentTime =
              saved >= range.current.start && saved < range.current.end
                ? saved
                : range.current.start;
            audio.playbackRate = speed;
          }}
          onPlay={(event) => {
            setAudioPlaying(true);
            if (
              event.currentTarget.currentTime >= range.current.end ||
              event.currentTarget.currentTime < range.current.start
            )
              event.currentTarget.currentTime = range.current.start;
            playbackPolicy.apply(
              event.currentTarget,
              range.current.end * 1000,
              playbackMode.current !== 'unit',
            );
          }}
          onTimeUpdate={(event) => {
            const audio = event.currentTarget;
            if (
              playbackPolicy.apply(audio, range.current.end * 1000, playbackMode.current !== 'unit')
            )
              return;
            props.onPosition(Math.round(audio.currentTime * 1000));
            if (mode !== 'sentence')
              setActiveSentence(
                segments.find(
                  (segment) =>
                    segment.timeStartMs !== null &&
                    segment.timeEndMs !== null &&
                    audio.currentTime * 1000 >= segment.timeStartMs &&
                    audio.currentTime * 1000 < segment.timeEndMs,
                )?.id ?? null,
              );
            if (audio.currentTime >= range.current.end) {
              if (mode === 'sentence' && loop) audio.currentTime = range.current.start;
              else {
                audio.pause();
              }
            }
          }}
          onPause={() => setAudioPlaying(false)}
          onError={() => setAudioError('音频文件暂时无法读取。')}
        />
        {mode !== 'original' ? (
          <AudioPlaybackPolicy policy={playbackPolicy} />
        ) : (
          <p>{t('完整原音频模式保留所有静音和旁白。')}</p>
        )}
        <p className="dictation-shortcuts" aria-label={t('听写快捷键')}>
          <Keyboard size={14} aria-hidden="true" />
          {shortcutHint('dictation.replay', t('重听本句'))}
          {shortcutHint('dictation.playToggle', t('播放 / 暂停'))}
          {shortcutHint('dictation.rewind', t('后退 3 秒', 'Rewind 3 seconds'))}
          {shortcutHint('dictation.forward', t('前进 3 秒', 'Forward 3 seconds'))}
          {shortcutHint('dictation.nextSentence', t('下一句'))}
          {shortcutHint(
            'dictation.toggleSlow',
            t('切换慢速／正常速度', 'Toggle slow / normal rate'),
          )}
          {shortcutHint('dictation.slower', t('降低播放速度', 'Decrease playback rate'))}
          {shortcutHint('dictation.faster', t('提高播放速度', 'Increase playback rate'))}
          {shortcutHint('dictation.prevBlank', t('上一个空格', 'Previous blank'))}
          {shortcutHint('dictation.nextBlank', t('下一个空格', 'Next blank'))}
          {shortcutHint('dictation.submit', t('提交本单元', 'Submit unit'))}
          {shortcutHint('dictation.skip', t('跳过当前空格', 'Skip current blank'))}
          <span>
            <kbd>Enter</kbd> {sentenceMode ? t('下一空，句末进入下一句') : t('下一空')}
          </span>
        </p>
      </section>
      <section className="dictation-sheet unit-sheet" aria-label={t('本单元全部句子')}>
        {segments.map((segment, index) => (
          <article
            key={segment.id}
            className={
              'unit-sentence' +
              (activeSentence === segment.id ? ' is-listening' : '') +
              (focusedSentence === segment.id ? ' is-focused' : '')
            }
          >
            <div className="unit-sentence-bar">
              <span>{t('第 {0} 句', undefined, [index + 1])}</span>
              <button
                className="button button--quiet button--small"
                disabled={!props.mediaUrl || !playbackRange(segment)}
                onClick={() => playSentence(segment.id)}
                aria-label={t('重听第 {0} 句', undefined, [index + 1])}
              >
                <RotateCcw size={14} />
                {t('重听')}{' '}
                <span>
                  {formatDuration(segment.timeStartMs ?? 0)}–
                  {formatDuration(segment.timeEndMs ?? 0)}
                </span>
              </button>
            </div>
            <div className="dictation-text">{renderSentence(segment.clozeText)}</div>
          </article>
        ))}
      </section>
      <div className="unit-submit panel">
        <div>
          <strong>{t('填完后统一订正')}</strong>
          <p>
            {t('已填写 {0} / {1} 空。未填写的空在提交时各计一个错空。', undefined, [
              filled,
              pending.length,
            ])}
          </p>
        </div>
        <button
          ref={submitRef}
          className="button button--primary"
          disabled={props.submitting}
          onClick={requestSubmit}
        >
          {props.submitting ? t('正在提交本单元…') : t('提交本单元并订正')}
        </button>
      </div>
      <dialog
        ref={submitConfirmationRef}
        className="unit-submit-confirmation"
        aria-labelledby="unit-submit-confirmation-title"
        onCancel={() => setConfirmUnanswered(false)}
        onClose={() => setConfirmUnanswered(false)}
      >
        <form method="dialog">
          <h2 id="unit-submit-confirmation-title">{t('确认提交本单元')}</h2>
          <p>
            {t('还有 {0} / {1} 个空未填写，提交后将计为错空。', undefined, [
              unanswered,
              pending.length,
            ])}
          </p>
          <div className="unit-submit-confirmation__actions">
            <button className="button button--outline" value="cancel">
              {t('返回填写')}
            </button>
            <button
              className="button button--primary"
              value="submit"
              onClick={props.onSubmit}
              disabled={props.submitting}
            >
              {t('仍要提交')}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
