import { StudioSelect, StudioOption } from './studio-select';
import { StudioSummary } from './studio-summary';
import { Download, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useState, type ComponentPropsWithoutRef, type RefObject } from 'react';
import { useCopy } from '../i18n/context';
import { formatDuration } from '../lib/format';
import './studio-audio.css';

type Props = Omit<ComponentPropsWithoutRef<'audio'>, 'controls'> & {
  ref: RefObject<HTMLAudioElement | null>;
  showPlay?: boolean;
  showSpeed?: boolean;
};

const initialPlayback = {
  time: 0,
  duration: 0,
  paused: true,
  volume: 1,
  muted: false,
  rate: 1,
  failed: false,
};

const mediaEvents = [
  'loadedmetadata',
  'durationchange',
  'timeupdate',
  'play',
  'pause',
  'ended',
  'volumechange',
  'ratechange',
  'emptied',
  'error',
];

const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function StudioAudio({
  ref,
  className,
  showPlay = true,
  showSpeed = true,
  ...props
}: Props) {
  const t = useCopy();
  const [playback, setPlayback] = useState(initialPlayback);
  const [playFailed, setPlayFailed] = useState(false);

  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    const update = () => {
      setPlayback({
        time: audio.currentTime,
        duration: Number.isFinite(audio.duration) ? audio.duration : 0,
        paused: audio.paused,
        volume: audio.volume,
        muted: audio.muted,
        rate: audio.playbackRate,
        failed: Boolean(audio.error),
      });
    };
    update();
    setPlayFailed(false);
    mediaEvents.forEach((event) => audio.addEventListener(event, update));
    return () => mediaEvents.forEach((event) => audio.removeEventListener(event, update));
  }, [ref, props.src]);

  function togglePlayback() {
    const audio = ref.current;
    if (!audio) return;
    setPlayFailed(false);
    if (!audio.paused) audio.pause();
    else {
      void audio.play().catch((error: unknown) => {
        if (
          ref.current === audio &&
          !(error instanceof DOMException && error.name === 'AbortError')
        )
          setPlayFailed(true);
      });
    }
  }

  const action = playback.paused ? t('播放音频') : t('暂停音频');
  const audioTime =
    formatDuration(playback.time * 1000) + ' / ' + formatDuration(playback.duration * 1000);
  const rates = playbackRates.includes(playback.rate)
    ? playbackRates
    : [...playbackRates, playback.rate].sort((left, right) => left - right);
  const muteLabel = playback.muted ? t('取消静音') : t('将音频静音');

  return (
    <div className="studio-audio" role="group" aria-label={t('音频控制')}>
      <audio
        {...props}
        ref={ref}
        className={className ? 'visually-hidden ' + className : 'visually-hidden'}
        aria-hidden="true"
      />
      {showPlay ? (
        <button
          type="button"
          className="icon-button studio-audio__play"
          aria-label={action}
          data-tooltip={action}
          disabled={playback.failed}
          onClick={togglePlayback}
        >
          {playback.paused ? (
            <Play size={16} aria-hidden="true" />
          ) : (
            <Pause size={16} aria-hidden="true" />
          )}
        </button>
      ) : null}
      <span className="studio-audio__time" aria-hidden="true">
        {audioTime}
      </span>
      <input
        type="range"
        className="studio-audio__seek"
        aria-label={t('播放位置')}
        aria-valuetext={audioTime}
        min={0}
        max={playback.duration || 1}
        step={0.01}
        value={Math.min(playback.time, playback.duration)}
        disabled={!playback.duration || playback.failed}
        onChange={(event) => {
          if (ref.current) ref.current.currentTime = event.target.valueAsNumber;
        }}
      />
      <details className="studio-audio__options">
        <StudioSummary
          className="icon-button"
          aria-label={t('音频选项')}
          data-tooltip={t('音频选项')}
        />
        <div className="studio-audio__menu">
          <div className="studio-audio__volume">
            <button
              type="button"
              className="icon-button"
              aria-label={muteLabel}
              data-tooltip={muteLabel}
              onClick={() => {
                if (ref.current) ref.current.muted = !ref.current.muted;
              }}
            >
              {playback.muted ? (
                <VolumeX size={16} aria-hidden="true" />
              ) : (
                <Volume2 size={16} aria-hidden="true" />
              )}
            </button>
            <input
              type="range"
              aria-label={t('音量')}
              min={0}
              max={100}
              value={playback.muted ? 0 : Math.round(playback.volume * 100)}
              onChange={(event) => {
                if (ref.current) {
                  ref.current.volume = event.target.valueAsNumber / 100;
                  ref.current.muted = false;
                }
              }}
            />
          </div>
          {showSpeed ? (
            <label className="studio-audio__speed">
              {t('播放速度')}
              <StudioSelect
                value={playback.rate}
                onValueChange={(selectedValue) => {
                  if (ref.current) ref.current.playbackRate = Number(selectedValue);
                }}
              >
                {rates.map((rate) => (
                  <StudioOption key={rate} value={rate}>
                    {rate}×
                  </StudioOption>
                ))}
              </StudioSelect>
            </label>
          ) : null}
          {props.src ? (
            <a className="button button--quiet button--small" href={props.src} download>
              <Download size={14} aria-hidden="true" /> {t('下载音频')}
            </a>
          ) : null}
        </div>
      </details>
      {playFailed ? (
        <small className="studio-audio__error" role="alert">
          {t('浏览器无法播放这段音频。')}
        </small>
      ) : null}
    </div>
  );
}
