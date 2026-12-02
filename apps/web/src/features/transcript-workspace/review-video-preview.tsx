import { SubtitleExportButton } from '../../components/subtitle-export';
import { useCopy } from '../../i18n/context';
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AudioLines,
  Captions,
  CaptionsOff,
  Maximize2,
  Pause,
  Play,
  Repeat2,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { MediaWaveform } from '../../api/http-api';
import { subtitleOcrApi, videoPlaybackUrl } from '../../api/proposed';
import type { ReviewSentence } from './review-logic';
import './review-workspace.css';

const PLAYBACK_RATES = [0.75, 1, 1.25] as const;

export function ReviewVideoPreview({
  materialId,
  revisionId,
  hasAudio,
  waveform,
  showTranscriptOverlay,
  onToggleTranscriptOverlay,
  sentence,
  positionMs,
  durationMs,
  playing,
  playbackRate,
  looping,
  volume,
  muted,
  onTogglePlayback,
  onSetPlaybackRate,
  onToggleLoop,
  onVolumeChange,
  onToggleMute,
  onVideoAvailabilityChange,
}: {
  materialId: string;
  revisionId: string | null;
  hasAudio: boolean;
  waveform: MediaWaveform | null;
  showTranscriptOverlay: boolean;
  onToggleTranscriptOverlay: () => void;
  sentence: ReviewSentence | null;
  positionMs: number;
  durationMs: number | null;
  playing: boolean;
  playbackRate: number;
  looping: boolean;
  volume: number;
  muted: boolean;
  onTogglePlayback: () => void;
  onSetPlaybackRate: (rate: number) => void;
  onToggleLoop: () => void;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onVideoAvailabilityChange: (available: boolean, durationMs: number | null) => void;
}) {
  const t = useCopy();
  const videoRef = useRef<HTMLVideoElement>(null);
  const floatingVideoRef = useRef<HTMLVideoElement>(null);
  const floatingCloseRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const floatingDrag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [videoStatus, setVideoStatus] = useState<'checking' | 'ready' | 'missing'>('checking');
  const [frameSourceReady, setFrameSourceReady] = useState(false);
  const [frameDurationMs, setFrameDurationMs] = useState<number | null>(null);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [floatingPosition, setFloatingPosition] = useState({ left: 0, top: 72 });
  const playbackUrl = videoPlaybackUrl(materialId);

  useEffect(() => {
    const controller = new AbortController();
    setFrameSourceReady(false);
    setFrameDurationMs(null);
    setVideoStatus('checking');
    void subtitleOcrApi
      .getVideoSource(materialId, controller.signal)
      .then((source) => {
        if (controller.signal.aborted) return;
        const ready = source.status === 'ready';
        setFrameSourceReady(ready);
        setFrameDurationMs(ready ? source.durationMs : null);
        setVideoStatus(ready ? 'ready' : 'missing');
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFrameSourceReady(false);
        setVideoStatus('missing');
      });
    return () => controller.abort();
  }, [materialId]);

  // The video is a silent picture slaved to the timeline's audio clock.
  useEffect(() => {
    if (videoStatus !== 'ready' || !Number.isFinite(positionMs)) return;
    const inlineVideo = videoRef.current;
    const floatingVideo = floatingVideoRef.current;
    const activeVideo = floatingOpen ? floatingVideo : inlineVideo;
    const inactiveVideo = floatingOpen ? inlineVideo : floatingVideo;
    const targetSeconds = Math.max(0, positionMs / 1000);
    for (const video of [inlineVideo, floatingVideo]) {
      if (!video) continue;
      video.playbackRate = playbackRate;
      if (!playing || Math.abs(video.currentTime - targetSeconds) > 0.35)
        video.currentTime = targetSeconds;
    }
    inactiveVideo?.pause();
    if (activeVideo) {
      if (playing) void activeVideo.play().catch(() => undefined);
      else activeVideo.pause();
    }
  }, [floatingOpen, playbackRate, playing, positionMs, videoStatus]);

  useEffect(() => {
    onVideoAvailabilityChange(frameSourceReady, frameDurationMs);
  }, [frameSourceReady, frameDurationMs, onVideoAvailabilityChange]);

  useEffect(() => {
    if (floatingOpen && videoStatus === 'ready') floatingCloseRef.current?.focus();
    else if (!floatingOpen) returnFocusRef.current?.focus();
  }, [floatingOpen, videoStatus]);

  const videoAvailable = videoStatus === 'ready';
  const audible = !muted && volume > 0;
  const VolumeIcon = !audible ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const volumePercent = muted ? 0 : Math.round(volume * 100);
  const captions =
    showTranscriptOverlay && sentence && !sentence.excluded ? (
      <div className="review-video-preview__captions" aria-live="polite">
        <span lang="en">{sentence.text}</span>
        {sentence.translation ? <span lang="zh-CN">{sentence.translation}</span> : null}
      </div>
    ) : null;

  function openFloatingPreview(event: ReactMouseEvent<HTMLElement>) {
    returnFocusRef.current = event.currentTarget;
    setFloatingPosition({ left: Math.max(12, window.innerWidth - 830), top: 72 });
    setFloatingOpen(true);
  }

  function beginFloatingDrag(event: ReactPointerEvent<HTMLElement>) {
    if (
      event.button !== 0 ||
      !event.currentTarget.contains(event.target as Node) ||
      (event.target instanceof Element && event.target.closest('button'))
    )
      return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    floatingDrag.current = { x: event.clientX, y: event.clientY, ...floatingPosition };
  }

  function moveFloatingPreview(event: ReactPointerEvent<HTMLElement>) {
    const start = floatingDrag.current;
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const width = Math.min(800, window.innerWidth - 24);
    const left = Math.max(
      12,
      Math.min(window.innerWidth - width - 12, start.left + event.clientX - start.x),
    );
    const top = Math.max(
      12,
      Math.min(window.innerHeight - 120, start.top + event.clientY - start.y),
    );
    setFloatingPosition({ left, top });
  }

  function endFloatingDrag(event: ReactPointerEvent<HTMLElement>) {
    floatingDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <section className="review-video-preview" aria-label={t('视频预览')}>
      <div className="review-video-preview__stage">
        <div
          className="review-video-preview__frame"
          tabIndex={videoAvailable ? -1 : undefined}
          onDoubleClick={videoAvailable ? openFloatingPreview : undefined}
        >
          {videoAvailable ? (
            <video
              ref={videoRef}
              className="review-video-preview__video"
              src={playbackUrl}
              muted
              playsInline
              preload="metadata"
              onError={() => setVideoStatus('missing')}
              aria-label={t('当前句视频画面，声音由时间轴播放')}
            />
          ) : (
            <div className="review-video-preview__audio-cover">
              {waveform?.peaks.length ? (
                <div className="review-video-preview__waveform" aria-label={t('音频波形预览')}>
                  {Array.from({ length: 100 }, (_, index) => {
                    const peakIndex = Math.min(
                      waveform.peaks.length - 1,
                      Math.floor((index / 100) * waveform.peaks.length),
                    );
                    const peak = waveform.peaks[peakIndex] ?? 0;
                    return (
                      <span key={index} style={{ height: `${Math.max(4, (peak / 255) * 100)}%` }} />
                    );
                  })}
                </div>
              ) : (
                <AudioLines size={28} aria-hidden="true" />
              )}
              <span>
                {videoStatus === 'checking'
                  ? t('正在检查视频画面…')
                  : hasAudio
                    ? t('这份材料没有视频画面，可以照常听音频校对')
                    : t('尚未添加音频或视频')}
              </span>
            </div>
          )}
          {videoAvailable ? captions : null}
        </div>
      </div>
      <div className="review-video-preview__controls">
        <button
          type="button"
          className="icon-button review-video-preview__play"
          aria-label={playing ? t('暂停视频预览') : t('播放视频预览')}
          data-tooltip={playing ? t('暂停视频预览') : t('播放视频预览')}
          disabled={!hasAudio}
          onClick={onTogglePlayback}
        >
          {playing ? <Pause size={17} /> : <Play size={17} />}
        </button>
        <span className="review-video-preview__time" aria-label={t('播放位置')}>
          <strong>{formatClock(positionMs)}</strong>
          {durationMs ? (
            <span className="review-video-preview__duration"> / {formatClock(durationMs)}</span>
          ) : null}
        </span>
        <div className="review-video-preview__rates" role="group" aria-label={t('播放速度')}>
          {PLAYBACK_RATES.map((rate) => (
            <button
              key={rate}
              type="button"
              className={playbackRate === rate ? 'is-active' : ''}
              aria-pressed={playbackRate === rate}
              onClick={() => onSetPlaybackRate(rate)}
            >
              {rate}×
            </button>
          ))}
        </div>
        <button
          type="button"
          className={'review-video-preview__toggle' + (looping ? ' is-active' : '')}
          aria-pressed={looping}
          data-tooltip={t('反复播放当前句')}
          onClick={onToggleLoop}
        >
          <Repeat2 size={15} aria-hidden="true" />
          <span className="review-video-preview__label">{t('循环本句')}</span>
        </button>
        <div className="review-video-preview__trailing">
          {videoAvailable ? (
            <button
              type="button"
              className={
                'review-video-preview__toggle' + (showTranscriptOverlay ? ' is-active' : '')
              }
              aria-pressed={showTranscriptOverlay}
              aria-label={t('显示校对字幕')}
              data-tooltip={t('在画面上方叠加当前句的原文和译文，便于对照画面里的字幕')}
              onClick={onToggleTranscriptOverlay}
            >
              {showTranscriptOverlay ? (
                <Captions size={15} aria-hidden="true" />
              ) : (
                <CaptionsOff size={15} aria-hidden="true" />
              )}
              <span className="review-video-preview__label">{t('字幕')}</span>
            </button>
          ) : null}
          <div className="review-volume" role="group" aria-label={t('音量')}>
            <button
              type="button"
              className="icon-button"
              aria-label={muted ? t('取消静音') : t('静音')}
              aria-pressed={muted}
              data-tooltip={muted ? t('取消静音') : t('静音')}
              disabled={!hasAudio}
              onClick={onToggleMute}
            >
              <VolumeIcon size={17} aria-hidden="true" />
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={volumePercent}
              aria-label={t('音量')}
              aria-valuetext={muted ? t('已静音') : `${volumePercent}%`}
              data-tooltip={muted ? t('已静音') : t('音量 {0}%', undefined, [volumePercent])}
              disabled={!hasAudio}
              onChange={(event) => onVolumeChange(Number(event.target.value) / 100)}
            />
          </div>
          {videoAvailable ? (
            <button
              type="button"
              className="icon-button"
              aria-label={t('打开大视频预览')}
              data-tooltip={t('打开可拖动的大视频预览（双击画面也可以）')}
              onClick={openFloatingPreview}
            >
              <Maximize2 size={16} />
            </button>
          ) : null}
        </div>
      </div>
      {videoAvailable && floatingOpen
        ? createPortal(
            <dialog
              className="review-video-preview__floating"
              data-shortcuts-modeless
              open
              aria-label={t('大视频预览')}
              tabIndex={-1}
              data-position-ms={positionMs}
              style={{ left: floatingPosition.left, top: floatingPosition.top }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Escape' &&
                  !event.defaultPrevented &&
                  event.target instanceof Element &&
                  event.target.closest('dialog') === event.currentTarget
                ) {
                  event.preventDefault();
                  setFloatingOpen(false);
                }
              }}
            >
              <header
                className="review-video-preview__floating-heading"
                onPointerDown={beginFloatingDrag}
                onPointerMove={moveFloatingPreview}
                onPointerUp={endFloatingDrag}
                onPointerCancel={endFloatingDrag}
              >
                <strong>{t('大视频预览')}</strong>
                <span>{t('{0}，跟随时间轴', undefined, [formatClock(positionMs)])}</span>
                {revisionId ? <SubtitleExportButton revisionId={revisionId} iconOnly /> : null}
                <button
                  ref={floatingCloseRef}
                  type="button"
                  className="icon-button"
                  aria-label={t('关闭大视频预览')}
                  onClick={() => setFloatingOpen(false)}
                >
                  <X size={16} />
                </button>
              </header>
              <div className="review-video-preview__floating-frame">
                <video
                  ref={floatingVideoRef}
                  className="review-video-preview__floating-video"
                  src={playbackUrl}
                  muted
                  playsInline
                  preload="metadata"
                  onError={() => setVideoStatus('missing')}
                  aria-label={t('跟随音频时间轴的大视频预览')}
                />
                {captions}
              </div>
            </dialog>,
            document.body,
          )
        : null}
    </section>
  );
}

function formatClock(milliseconds: number) {
  const seconds = Math.max(0, milliseconds) / 1000;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
}
