import { useShortcutOverrides } from '../lib/shortcut-settings';
import { actionShortcuts, matchShortcut, shortcutContextBlocked } from '../lib/shortcuts';
import { useCopy } from '../i18n/context';
import {
  ChevronLeft,
  ChevronRight,
  FileAudio2,
  Flag,
  Headphones,
  LoaderCircle,
  MousePointer2,
  MoveHorizontal,
  Pause,
  Play,
  Scissors,
  Trash2,
  Undo2,
  Redo2,
} from 'lucide-react';
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.js';
import TimelinePlugin from 'wavesurfer.js/dist/plugins/timeline.js';
import type { MediaWaveform } from '../api/http-api';
import { StudioAudio } from './studio-audio';
import './audio-alignment-editor.css';

function themeToken(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export interface AlignmentCue {
  id: string;
  text: string;
  startMs: number | null;
  endMs: number | null;
  excluded: boolean;
  startOrigin?: 'explicit' | 'previous' | 'zero' | null;
  /** Saved listening range for unchanged boundaries; auditions play what the learner will hear. */
  playbackStartMs?: number;
  playbackEndMs?: number;
}

export interface AudioAlignmentPlayback {
  seek: (ms: number) => void;
  markBoundary: (side: 'start' | 'end') => void;
  togglePlayback: () => void;
  /** The media clock right now, finer than the last position event. */
  positionMs: () => number;
  replayCurrent: () => void;
  toggleLoop: () => void;
  setPlaybackRate: (rate: number) => void;
}

interface AudioAlignmentEditorProps {
  ref?: Ref<AudioAlignmentPlayback>;
  onPlaybackChange?: (playing: boolean) => void;
  onLoopChange?: (loop: boolean) => void;
  onPlaybackRateChange?: (rate: number) => void;
  /** Linear gain 0–1 for the shared audio clock; the video picture stays silent. */
  volume?: number;
  muted?: boolean;
  variant?: 'editor' | 'range';
  audioUrl?: string | null;
  /** Pre-computed peaks let the player stream the media instead of decoding the whole file. */
  loadWaveform?: (signal: AbortSignal) => Promise<MediaWaveform>;
  /** Share already-loaded peaks with the audio-only preview without a second decoder. */
  onWaveformLoaded?: (waveform: MediaWaveform) => void;
  waveformHeight?: number;
  timelineHeight?: number;
  onVisibleRangeChange?: (range: { startMs: number; endMs: number }) => void;
  segments: AlignmentCue[];
  activeSegmentId: string;
  disabled?: boolean;
  reviewMode?: boolean;
  /** Manual timing: choosing a sentence never seeks or pauses, and playback never chooses one. */
  timingMode?: boolean;
  contextRange?: { startMs: number; endMs: number };
  onSelect: (id: string) => void;
  onChange: (
    id: string,
    range: { startMs: number | null; endMs: number | null; startExplicit?: boolean },
  ) => void;
  onCompleteAndNext: (id: string, range: { startMs: number; endMs: number }) => void;
  onPositionChange?: (ms: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /** Extra control in the heading row; it adds no height, so it may appear late. */
  headingAccessory?: ReactNode;
  /** Right click on a sentence block in the waveform. */
  onCueContextMenu?: (id: string, point: { x: number; y: number }) => void;
}

type DisplayWindow = 'auto' | 'custom' | 'full' | 15 | 30 | 60;
type TimelineTool = 'playhead' | 'range';
type NavigatorDragKind = 'pan' | 'start' | 'end';

interface NavigatorDrag {
  pointerId: number;
  kind: NavigatorDragKind;
  startX: number;
  startRange: [number, number];
  trackWidth: number;
}

const MIN_NAVIGATOR_RANGE_MS = 500;

function formattedTimestamp(ms: number) {
  const tenths = Math.floor(ms / 100);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

function validRange(
  cue: AlignmentCue | undefined,
  duration: number,
): cue is AlignmentCue & { startMs: number; endMs: number } {
  return Boolean(
    cue &&
    cue.startMs != null &&
    cue.endMs != null &&
    cue.startMs >= 0 &&
    cue.endMs > cue.startMs &&
    cue.endMs <= duration,
  );
}

function validContextRange(
  range: AudioAlignmentEditorProps['contextRange'],
  duration: number,
): range is { startMs: number; endMs: number } {
  return Boolean(
    range && range.startMs >= 0 && range.endMs > range.startMs && range.endMs <= duration,
  );
}

/** One media clock for the whole document; cue changes never recreate the player. */
export function AudioAlignmentEditor(props: AudioAlignmentEditorProps) {
  const t = useCopy();
  const timestamp = (ms: number | null) => (ms == null ? t('未定位') : formattedTimestamp(ms));
  const { audioUrl, segments, activeSegmentId, variant = 'editor' } = props;
  const waveformHeight = props.waveformHeight ?? 100;
  const timelineHeight = props.timelineHeight ?? 22;
  const propsRef = useRef(props);
  propsRef.current = props;
  const editorRef = useRef<HTMLDivElement>(null);
  const waveformRef = useRef<HTMLDivElement>(null);
  const navigatorTrackRef = useRef<HTMLDivElement>(null);
  const waveRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<RegionsPlugin | null>(null);
  const timelineRef = useRef<ReturnType<typeof TimelinePlugin.create> | null>(null);
  const timelineHeightRef = useRef(timelineHeight);
  const audioRef = useRef<HTMLAudioElement>(null);
  const suppressRef = useRef(false);
  const continuousNextRef = useRef<string | null>(null);
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const followPlayheadRef = useRef(true);
  followPlayheadRef.current = followPlayhead;
  const auditionEndRef = useRef<number | null>(null);
  const loopCurrentRef = useRef(false);
  const scrubbingRef = useRef(false);
  const suppressFollowUntilRef = useRef(0);
  const waveformGestureRef = useRef(false);
  const navigatorDragRef = useRef<NavigatorDrag | null>(null);
  const selectionOriginRef = useRef<{
    id: string;
    origin: 'playback' | 'user';
  } | null>(null);
  const lastPlaybackCueRef = useRef<string | null>(null);
  const durationRef = useRef(0);
  /** A seek asked for before the media knows its length; applied once it is ready. */
  const pendingSeekRef = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    propsRef.current.onPlaybackChange?.(playing);
  }, [playing]);
  const volume = props.volume ?? 1;
  const muted = props.muted ?? false;
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted;
    }
    const wave = waveRef.current;
    if (wave) {
      wave.setVolume(volume);
      wave.setMuted(muted);
    }
  }, [volume, muted, ready, fallback]);
  useImperativeHandle(props.ref, () => ({
    seek,
    markBoundary: mark,
    togglePlayback,
    positionMs: currentMs,
    replayCurrent: audition,
    toggleLoop() {
      loopCurrentRef.current = !loopCurrentRef.current;
      propsRef.current.onLoopChange?.(loopCurrentRef.current);
      if (loopCurrentRef.current) audition();
    },
    setPlaybackRate(rate) {
      if (![0.75, 1, 1.25].includes(rate)) return;
      if (audioRef.current) audioRef.current.playbackRate = rate;
      else waveRef.current?.setPlaybackRate(rate);
      propsRef.current.onPlaybackRateChange?.(rate);
    },
  }));
  const [durationMs, setDurationMs] = useState(0);
  const [positionMs, setPositionMs] = useState(0);
  const [visibleRangeMs, setVisibleRangeMs] = useState<[number, number]>([0, 30_000]);
  useEffect(() => {
    propsRef.current.onVisibleRangeChange?.({
      startMs: visibleRangeMs[0],
      endMs: visibleRangeMs[1],
    });
  }, [visibleRangeMs]);
  const visibleRangeRef = useRef(visibleRangeMs);
  visibleRangeRef.current = visibleRangeMs;
  const [displayWindow, setDisplayWindow] = useState<DisplayWindow>('auto');
  const [timelineTool, setTimelineTool] = useState<TimelineTool>('playhead');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const activeIndex = segments.findIndex((cue) => cue.id === activeSegmentId);
  const active = segments[activeIndex];
  const timelineToolRef = useRef(timelineTool);
  timelineToolRef.current = timelineTool;
  const timedCount = segments.filter((cue) => !cue.excluded && validRange(cue, durationMs)).length;
  const selectedWindow =
    displayWindow === 'custom'
      ? null
      : displayWindow === 'auto'
        ? durationMs > 0 && durationMs < 30_000
          ? 'full'
          : 30
        : displayWindow;
  const visibleWindowSeconds =
    displayWindow === 'custom'
      ? Math.max(0.001, (visibleRangeMs[1] - visibleRangeMs[0]) / 1000)
      : durationMs > 0
        ? selectedWindow === 'full'
          ? durationMs / 1000
          : Math.min(selectedWindow ?? 30, durationMs / 1000)
        : 30;
  const showPointMarkers = Boolean(active && !active.excluded && !validRange(active, durationMs));
  const startMarkerPercent = showPointMarkers ? visiblePercent(active?.startMs) : null;
  const endMarkerPercent = showPointMarkers ? visiblePercent(active?.endMs) : null;
  const playheadPercent = visiblePercent(positionMs);
  const navigatorStartPercent =
    durationMs > 0 ? Math.max(0, Math.min(100, (visibleRangeMs[0] / durationMs) * 100)) : 0;
  const navigatorEndPercent =
    durationMs > 0 ? Math.max(0, Math.min(100, (visibleRangeMs[1] / durationMs) * 100)) : 0;
  const navigatorWidthPercent = Math.max(0, navigatorEndPercent - navigatorStartPercent);

  function currentCue() {
    return propsRef.current.segments.find((cue) => cue.id === propsRef.current.activeSegmentId);
  }
  function currentMs() {
    return Math.round(
      (audioRef.current?.currentTime ?? waveRef.current?.getCurrentTime() ?? 0) * 1000,
    );
  }
  function pause() {
    waveRef.current?.pause();
    audioRef.current?.pause();
  }
  function seek(ms: number, followViewport = true) {
    if (durationRef.current <= 0) {
      pendingSeekRef.current = ms;
      return;
    }
    pendingSeekRef.current = null;
    const time = Math.max(0, Math.min(ms, durationRef.current)) / 1000;
    if (audioRef.current) audioRef.current.currentTime = time;
    else waveRef.current?.setTime(time);
    const nextPosition = Math.round(time * 1000);
    setPositionMs(nextPosition);
    propsRef.current.onPositionChange?.(nextPosition);
    const [viewStartMs, viewEndMs] = visibleRangeMs;
    if (followViewport && (nextPosition < viewStartMs || nextPosition > viewEndMs)) {
      const margin = Math.min(3, visibleWindowSeconds / 6);
      waveRef.current?.setScrollTime(Math.max(0, nextPosition / 1000 - margin));
    }
  }

  function applyNavigatorRange(startMs: number, endMs: number, zoom: boolean) {
    const duration = durationRef.current;
    if (!duration) return;
    const minRange = Math.min(MIN_NAVIGATOR_RANGE_MS, duration);
    const span = Math.max(minRange, Math.min(duration, endMs - startMs));
    const start = Math.max(0, Math.min(startMs, duration - span));
    const end = start + span;
    setDisplayWindow('custom');
    setVisibleRangeMs([start, end]);

    const wave = waveRef.current;
    if (!wave) return;
    if (zoom) {
      const width = wave.getWidth();
      if (width > 0) wave.zoom(width / (span / 1000));
    }
    const updateScroll = () => {
      if (waveRef.current === wave) wave.setScrollTime(start / 1000);
    };
    if (zoom) {
      requestAnimationFrame(() => {
        updateScroll();
      });
    } else {
      updateScroll();
    }
  }

  function beginNavigatorDrag(event: PointerEvent<HTMLDivElement>, kind: NavigatorDragKind) {
    if (!ready || fallback || durationMs <= 0) return;
    const track = navigatorTrackRef.current;
    const rect = track?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    editorRef.current?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    navigatorDragRef.current = {
      pointerId: event.pointerId,
      kind,
      startX: event.clientX,
      startRange: visibleRangeMs,
      trackWidth: rect.width,
    };
  }

  function moveNavigatorDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = navigatorDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const duration = durationRef.current;
    const [startMs, endMs] = drag.startRange;
    const span = endMs - startMs;
    const deltaMs = ((event.clientX - drag.startX) / drag.trackWidth) * duration;
    if (drag.kind === 'pan') {
      const nextStart = Math.max(0, Math.min(duration - span, startMs + deltaMs));
      applyNavigatorRange(nextStart, nextStart + span, false);
    } else if (drag.kind === 'start') {
      const nextStart = Math.max(
        0,
        Math.min(endMs - Math.min(MIN_NAVIGATOR_RANGE_MS, duration), startMs + deltaMs),
      );
      applyNavigatorRange(nextStart, endMs, true);
    } else {
      const nextEnd = Math.max(
        startMs + Math.min(MIN_NAVIGATOR_RANGE_MS, duration),
        Math.min(duration, endMs + deltaMs),
      );
      applyNavigatorRange(startMs, nextEnd, true);
    }
  }

  function endNavigatorDrag(event: PointerEvent<HTMLDivElement>) {
    if (navigatorDragRef.current?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    navigatorDragRef.current = null;
  }

  function navigatorKeyDown(event: KeyboardEvent<HTMLDivElement>, kind: NavigatorDragKind) {
    if (!ready || fallback || !durationMs) return;
    const [startMs, endMs] = visibleRangeMs;
    const span = endMs - startMs;
    const baseStep = Math.max(100, (kind === 'pan' ? durationMs : span) * 0.01);
    const step = event.shiftKey ? baseStep * 10 : baseStep;
    let nextStart = startMs;
    let nextEnd = endMs;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      if (kind === 'pan') nextStart -= step;
      else if (kind === 'start') nextStart -= step;
      else nextEnd -= step;
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      if (kind === 'pan') nextStart += step;
      else if (kind === 'start') nextStart += step;
      else nextEnd += step;
    } else if (event.key === 'Home') {
      if (kind === 'pan' || kind === 'start') nextStart = 0;
      else nextEnd = startMs + Math.min(MIN_NAVIGATOR_RANGE_MS, durationMs);
    } else if (event.key === 'End') {
      if (kind === 'pan') nextStart = durationMs - span;
      else if (kind === 'start') nextStart = endMs - Math.min(MIN_NAVIGATOR_RANGE_MS, durationMs);
      else nextEnd = durationMs;
    } else {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (kind === 'pan') {
      nextStart = Math.max(0, Math.min(durationMs - span, nextStart));
      applyNavigatorRange(nextStart, nextStart + span, false);
    } else if (kind === 'start') {
      nextStart = Math.max(
        0,
        Math.min(endMs - Math.min(MIN_NAVIGATOR_RANGE_MS, durationMs), nextStart),
      );
      applyNavigatorRange(nextStart, endMs, true);
    } else {
      nextEnd = Math.max(
        startMs + Math.min(MIN_NAVIGATOR_RANGE_MS, durationMs),
        Math.min(durationMs, nextEnd),
      );
      applyNavigatorRange(startMs, nextEnd, true);
    }
  }
  function pointerPosition(clientX: number) {
    const rect = waveformRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return currentMs();
    const [viewStartMs, viewEndMs] = visibleRangeMs;
    const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(viewStartMs + fraction * (viewEndMs - viewStartMs));
  }
  function beginPlayheadDrag(event: PointerEvent<HTMLDivElement>) {
    if (propsRef.current.disabled || timelineToolRef.current !== 'playhead') return;
    event.preventDefault();
    event.stopPropagation();
    auditionEndRef.current = null;
    pause();
    scrubbingRef.current = true;
    suppressFollowUntilRef.current = Date.now() + 300;
    event.currentTarget.setPointerCapture(event.pointerId);
    seek(pointerPosition(event.clientX));
  }
  function movePlayheadDrag(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.preventDefault();
    seek(pointerPosition(event.clientX));
  }
  function endPlayheadDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    scrubbingRef.current = false;
    suppressFollowUntilRef.current = Date.now() + 300;
  }
  function waveformPointerDown() {
    editorRef.current?.focus({ preventScroll: true });
    if (propsRef.current.disabled) return;
    waveformGestureRef.current = true;
    scrubbingRef.current = true;
    suppressFollowUntilRef.current = Date.now() + 300;
    if (timelineToolRef.current === 'range') {
      auditionEndRef.current = null;
      pause();
    }
  }
  function finishWaveformGesture() {
    if (!waveformGestureRef.current) return;
    waveformGestureRef.current = false;
    scrubbingRef.current = false;
    suppressFollowUntilRef.current = Date.now() + 300;
  }
  function followPlayback(ms: number) {
    const current = propsRef.current;
    if (
      current.reviewMode ||
      current.timingMode ||
      scrubbingRef.current ||
      Date.now() < suppressFollowUntilRef.current
    )
      return;
    const cue = current.segments.find(
      (candidate) =>
        !candidate.excluded &&
        validRange(candidate, durationRef.current) &&
        ms >= candidate.startMs &&
        ms < candidate.endMs,
    );
    if (!cue) {
      lastPlaybackCueRef.current = null;
      return;
    }
    if (cue.id === current.activeSegmentId) {
      lastPlaybackCueRef.current = cue.id;
      return;
    }
    if (selectionOriginRef.current?.origin === 'user' && selectionOriginRef.current.id === cue.id)
      return;
    if (cue.id === lastPlaybackCueRef.current) return;
    lastPlaybackCueRef.current = cue.id;
    selectionOriginRef.current = { id: cue.id, origin: 'playback' };
    current.onSelect(cue.id);
  }
  function updatePlaybackTime(seconds: number, pausePlayer?: (endMs: number) => void) {
    const timeMs = Math.max(0, Math.round(seconds * 1000));
    const loopCue = currentCue();
    if (
      loopCurrentRef.current &&
      !propsRef.current.timingMode &&
      validRange(loopCue, durationRef.current) &&
      timeMs >= loopCue.endMs
    ) {
      seek(loopCue.startMs);
      void play(loopCue.startMs);
      return;
    }
    setPositionMs(timeMs);
    propsRef.current.onPositionChange?.(timeMs);
    const wave = waveRef.current;
    if (
      wave?.isPlaying() &&
      followPlayheadRef.current &&
      !navigatorDragRef.current &&
      !scrubbingRef.current
    ) {
      const [start, end] = visibleRangeRef.current;
      const span = end - start;
      // Page the current window before the head leaves it. Never alter subtitle boundaries.
      if (span > 0 && (timeMs < start || timeMs >= end - span * 0.1)) {
        const nextStart = Math.max(0, Math.min(durationRef.current - span, timeMs - span * 0.15));
        if (Math.abs(nextStart - start) > 1) wave.setScrollTime(nextStart / 1000);
      }
    }
    const auditionEnd = auditionEndRef.current;
    if (auditionEnd != null && timeMs >= auditionEnd) {
      auditionEndRef.current = null;
      pausePlayer?.(auditionEnd);
      followPlayback(Math.max(0, auditionEnd - 1));
      return;
    }
    if (!scrubbingRef.current && Date.now() >= suppressFollowUntilRef.current)
      followPlayback(timeMs);
  }
  function selectByUser(id: string) {
    if (propsRef.current.disabled) return;
    selectionOriginRef.current = { id, origin: 'user' };
    lastPlaybackCueRef.current = null;
    propsRef.current.onSelect(id);
  }
  function commitRegion(region: Region, id: string) {
    const startMs = Math.max(0, Math.round(region.start * 10) * 100);
    const endMs = Math.min(durationRef.current, Math.round(region.end * 10) * 100);
    if (endMs <= startMs) return;
    propsRef.current.onChange(id, { startMs, endMs, startExplicit: true });
    setError('');
  }
  function clearCurrentRange() {
    const cue = currentCue();
    if (!cue || cue.excluded || propsRef.current.disabled) return;
    auditionEndRef.current = null;
    propsRef.current.onChange(cue.id, {
      startMs: null,
      endMs: null,
      startExplicit: true,
    });
    setError('');
  }

  function visiblePercent(ms: number | null | undefined): number | null {
    if (ms == null) return null;
    const [viewStartMs, viewEndMs] = visibleRangeMs;
    if (viewEndMs <= viewStartMs || ms < viewStartMs || ms > viewEndMs) return null;
    return Math.max(0, Math.min(100, ((ms - viewStartMs) / (viewEndMs - viewStartMs)) * 100));
  }

  useEffect(() => {
    if (!audioUrl || !waveformRef.current) return;
    let disposed = false;
    let wave: WaveSurfer | undefined;
    let timelinePlugin: ReturnType<typeof TimelinePlugin.create> | undefined;
    const unsubscribers: Array<() => void> = [];
    setReady(false);
    setFallback(false);
    setPlaying(false);
    setDurationMs(0);
    durationRef.current = 0;
    setPositionMs(0);
    setVisibleRangeMs([0, 30_000]);
    setDisplayWindow((current) => (current === 'custom' ? 'auto' : current));
    setProgress(0);
    setError('');
    auditionEndRef.current = null;
    selectionOriginRef.current = null;
    lastPlaybackCueRef.current = null;
    const regions = RegionsPlugin.create();
    regionsRef.current = regions;
    const fail = () => {
      if (disposed) return;
      wave?.pause();
      setPlaying(false);
      setFallback(true);
      setError('波形加载失败，已切换原生播放器；仍可播放、标记和连续切句。');
    };
    const container = waveformRef.current;
    const waveformRequest = new AbortController();
    const start = (waveform?: MediaWaveform) => {
      if (disposed) return;
      try {
        timelinePlugin = TimelinePlugin.create({
          height: propsRef.current.timelineHeight ?? 22,
          style: { color: themeToken('--muted'), fontSize: themeToken('--text-xs') },
        });
        timelineRef.current = timelinePlugin;
        timelineHeightRef.current = propsRef.current.timelineHeight ?? 22;
        wave = WaveSurfer.create({
          container,
          url: audioUrl,
          ...(waveform
            ? {
                peaks: [Float32Array.from(waveform.peaks, (peak) => peak / 255)],
                duration: waveform.durationMs / 1000,
              }
            : {}),
          height: propsRef.current.waveformHeight ?? 100,
          barWidth: 2,
          barGap: 1,
          barRadius: 1,
          normalize: true,
          // Dragging belongs to Regions. Enabling dragToSeek would consume the gesture.
          dragToSeek: false,
          // The range navigator owns scrolling; playback follows without changing its zoom.
          autoScroll: false,
          autoCenter: false,
          hideScrollbar: true,
          waveColor: themeToken('--waveform-idle'),
          progressColor: themeToken('--waveform-progress'),
          cursorColor: themeToken('--waveform-cursor'),
          cursorWidth: 2,
          plugins: [regions, timelinePlugin],
        });
        waveRef.current = wave;
        const player = wave;
        unsubscribers.push(
          player.on('ready', (duration) => {
            if (disposed) return;
            durationRef.current = Math.round(duration * 1000);
            setDurationMs(durationRef.current);
            setVisibleRangeMs([0, Math.min(durationRef.current, 30_000)]);
            setReady(true);
          }),
        );
        unsubscribers.push(
          player.on('scroll', (visibleStart, visibleEnd) => {
            if (!disposed)
              setVisibleRangeMs([
                Math.max(0, Math.round(visibleStart * 1000)),
                Math.min(durationRef.current, Math.round(visibleEnd * 1000)),
              ]);
          }),
        );
        unsubscribers.push(
          player.on('loading', (percent) => {
            if (!disposed) setProgress(percent);
          }),
        );
        unsubscribers.push(
          player.on('play', () => {
            if (!disposed) setPlaying(true);
          }),
        );
        unsubscribers.push(
          player.on('pause', () => {
            if (!disposed) setPlaying(false);
          }),
        );
        unsubscribers.push(
          player.on('finish', () => {
            if (!disposed) {
              setPlaying(false);
              auditionEndRef.current = null;
            }
          }),
        );
        unsubscribers.push(
          player.on('timeupdate', (seconds) => {
            if (disposed) return;
            updatePlaybackTime(seconds, () => player.pause());
          }),
        );
        unsubscribers.push(
          player.on('seeking', (seconds) => {
            if (!disposed) updatePlaybackTime(seconds, () => player.pause());
          }),
        );
        unsubscribers.push(player.on('error', fail));
        unsubscribers.push(
          regions.on('region-created', (region) => {
            if (suppressRef.current || disposed) return;
            if (propsRef.current.disabled || timelineToolRef.current !== 'range') {
              region.remove();
              return;
            }
            const cue = currentCue();
            if (cue && !cue.excluded) commitRegion(region, cue.id);
            // User drag creates a temporary region. React synchronizes the stable cue ID.
            region.remove();
          }),
        );
        unsubscribers.push(
          regions.on('region-updated', (region) => {
            if (!suppressRef.current && !disposed && !propsRef.current.disabled)
              commitRegion(region, region.id);
          }),
        );
        unsubscribers.push(
          regions.on('region-clicked', (region, event) => {
            event.stopPropagation();
            if (disposed) return;
            if (propsRef.current.disabled) return;
            auditionEndRef.current = null;
            pause();
            selectByUser(region.id);
            seek(region.start * 1000);
          }),
        );
      } catch {
        fail();
      }
    };
    // Without peaks WaveSurfer downloads and decodes the whole file (~150 MiB for 10 minutes).
    const loadWaveform = propsRef.current.loadWaveform;
    if (loadWaveform)
      loadWaveform(waveformRequest.signal).then(
        (waveform) => {
          if (disposed) return;
          propsRef.current.onWaveformLoaded?.(waveform);
          start(waveform);
        },
        () => start(),
      );
    else start();
    return () => {
      disposed = true;
      waveformRequest.abort();
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      wave?.destroy();
      if (waveRef.current === wave) waveRef.current = null;
      if (regionsRef.current === regions) regionsRef.current = null;
      if (timelineRef.current === timelinePlugin) timelineRef.current = null;
    };
  }, [audioUrl]);

  useEffect(() => {
    waveRef.current?.setOptions({ height: waveformHeight });
  }, [audioUrl, waveformHeight]);

  useEffect(() => {
    const wave = waveRef.current;
    const currentTimeline = timelineRef.current;
    if (!wave || !currentTimeline || timelineHeightRef.current === timelineHeight) return;

    wave.unregisterPlugin(currentTimeline);
    const nextTimeline = TimelinePlugin.create({
      height: timelineHeight,
      style: { color: themeToken('--muted'), fontSize: themeToken('--text-xs') },
    });
    timelineRef.current = nextTimeline;
    timelineHeightRef.current = timelineHeight;
    wave.registerPlugin(nextTimeline);
  }, [audioUrl, timelineHeight]);

  useEffect(() => {
    const regions = regionsRef.current;
    if (!ready || fallback || !regions || props.disabled || timelineTool !== 'range') return;
    return regions.enableDragSelection({ color: 'var(--waveform-selection)', minLength: 0.1 });
  }, [ready, fallback, props.disabled, timelineTool]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => audio?.pause();
  }, [audioUrl, fallback]);

  useEffect(() => {
    if (!ready) return;
    if (
      selectionOriginRef.current?.origin === 'playback' &&
      selectionOriginRef.current.id === activeSegmentId
    ) {
      selectionOriginRef.current = null;
      lastPlaybackCueRef.current = activeSegmentId;
      return;
    }
    selectionOriginRef.current = null;
    lastPlaybackCueRef.current = null;
    if (continuousNextRef.current === activeSegmentId) {
      continuousNextRef.current = null;
      return;
    }
    continuousNextRef.current = null;
    auditionEndRef.current = null;
    // Timing moves the sentence while the media keeps running under the learner's keys.
    if (propsRef.current.timingMode) return;
    pause();
    const current = propsRef.current;
    const cue = currentCue();
    const initialPosition =
      cue?.startMs ??
      cue?.endMs ??
      (current.reviewMode && validContextRange(current.contextRange, durationRef.current)
        ? current.contextRange.startMs
        : null);
    if (initialPosition != null) {
      const followViewport = displayWindow !== 'custom';
      seek(initialPosition, followViewport);
      if (followViewport) {
        const margin = Math.min(3, visibleWindowSeconds / 6);
        waveRef.current?.setScrollTime(Math.max(0, initialPosition / 1000 - margin));
      }
    }
  }, [activeSegmentId, ready, fallback, props.reviewMode]);

  // Runs after the sentence effect above, so an explicit early seek wins over the cue start.
  useEffect(() => {
    if (!ready || pendingSeekRef.current === null) return;
    seek(pendingSeekRef.current);
  }, [ready, fallback]);

  useEffect(() => {
    const regions = regionsRef.current;
    if (!ready || fallback || !regions) return;
    suppressRef.current = true;
    const existing = new Map(regions.getRegions().map((region) => [region.id, region]));
    segments.forEach((cue, index) => {
      if (cue.excluded || !validRange(cue, durationMs)) return;
      const color =
        cue.id === activeSegmentId ? 'var(--waveform-active)' : 'var(--waveform-inactive)';
      const content = `${String(index + 1).padStart(2, '0')}  ${cue.text.replace(/\s+/gu, ' ').slice(0, 90)}`;
      const region = existing.get(cue.id);
      const editable = !props.disabled && (!props.reviewMode || cue.id === activeSegmentId);
      if (region) {
        region.setOptions({
          start: cue.startMs / 1000,
          end: cue.endMs / 1000,
          color,
          content,
          drag: editable,
          resize: editable,
        });
        existing.delete(cue.id);
      } else {
        regions.addRegion({
          id: cue.id,
          start: cue.startMs / 1000,
          end: cue.endMs / 1000,
          color,
          content,
          minLength: 0.1,
          drag: editable,
          resize: editable,
        });
      }
    });
    existing.forEach((region) => region.remove());
    suppressRef.current = false;
  }, [segments, activeSegmentId, ready, fallback, durationMs, props.reviewMode, props.disabled]);

  useEffect(() => {
    const wave = waveRef.current;
    const container = waveformRef.current;
    if (!ready || fallback || !container || !wave || !durationMs) return;
    if (displayWindow === 'custom') return;
    const updateWindow = () => {
      const width = wave.getWidth();
      if (width <= 0 || visibleWindowSeconds <= 0) return;
      wave.zoom(width / visibleWindowSeconds);
      const cue = currentCue();
      const anchorMs =
        cue?.startMs ??
        cue?.endMs ??
        (propsRef.current.reviewMode &&
        validContextRange(propsRef.current.contextRange, durationRef.current)
          ? propsRef.current.contextRange.startMs
          : currentMs());
      const margin = Math.min(3, visibleWindowSeconds / 6);
      requestAnimationFrame(() => {
        if (waveRef.current === wave) wave.setScrollTime(Math.max(0, anchorMs / 1000 - margin));
      });
    };
    updateWindow();
    const observer = new ResizeObserver(updateWindow);
    observer.observe(container);
    return () => observer.disconnect();
  }, [ready, fallback, durationMs, displayWindow, visibleWindowSeconds, props.reviewMode]);

  async function play(fromMs?: number, untilMs?: number) {
    setError('');
    auditionEndRef.current = untilMs ?? null;
    try {
      const audio = audioRef.current;
      if (audio) {
        if (fromMs != null) audio.currentTime = fromMs / 1000;
        await audio.play();
      } else if (waveRef.current) {
        await waveRef.current.play(
          fromMs == null ? undefined : fromMs / 1000,
          untilMs == null ? undefined : untilMs / 1000,
        );
      }
    } catch {
      setError('浏览器无法播放这段音频。');
    }
  }
  function togglePlayback() {
    if (playing) {
      auditionEndRef.current = null;
      pause();
    } else void play(currentMs() >= durationMs ? 0 : currentMs());
  }
  function audition() {
    const cue = currentCue();
    if (validRange(cue, durationRef.current)) {
      pause();
      void play(
        cue.playbackStartMs ?? cue.startMs,
        loopCurrentRef.current ? undefined : (cue.playbackEndMs ?? cue.endMs),
      );
    }
  }
  function auditionContext() {
    const range = propsRef.current.contextRange;
    if (!validContextRange(range, durationRef.current)) return;
    pause();
    void play(range.startMs, range.endMs);
  }
  function mark(side: 'start' | 'end') {
    const cue = currentCue();
    if (!ready || !cue || cue.excluded || propsRef.current.disabled) return;
    const value = Math.min(Math.round(currentMs() / 100) * 100, durationRef.current);
    if (
      (side === 'start' && cue.endMs != null && value >= cue.endMs) ||
      (side === 'end' && cue.startMs != null && value <= cue.startMs)
    ) {
      setError('开始时间必须早于结束时间，请移动播放头后再标记。');
      return;
    }
    setError('');
    props.onChange(
      cue.id,
      side === 'start'
        ? { startMs: value, endMs: cue.endMs, startExplicit: true }
        : { startMs: cue.startMs, endMs: value },
    );
  }
  function cutNext() {
    const current = propsRef.current;
    const index = current.segments.findIndex((cue) => cue.id === current.activeSegmentId);
    const cue = current.segments[index];
    const endMs = Math.min(Math.round(currentMs() / 100) * 100, durationRef.current);
    if (
      !ready ||
      !cue ||
      cue.excluded ||
      current.disabled ||
      cue.startMs == null ||
      endMs <= cue.startMs
    ) {
      setError('先确定本句起点，播放到句尾后再切到下一句。');
      return;
    }
    setError('');
    auditionEndRef.current = null;
    const audio = audioRef.current;
    const isPlaying = audio ? !audio.paused : waveRef.current?.isPlaying();
    continuousNextRef.current = isPlaying ? (current.segments[index + 1]?.id ?? null) : null;
    // Remove the media player's old audition stop while retaining the live playhead.
    if (isPlaying && !fallback) void play(currentMs());
    current.onCompleteAndNext(cue.id, { startMs: cue.startMs, endMs });
  }
  const shortcutOverrides = useShortcutOverrides();
  const playbackShortcut = actionShortcuts(
    props.reviewMode ? 'transcript.playToggle' : 'audio.playToggle',
    shortcutOverrides,
  );
  const startShortcut = actionShortcuts(
    props.reviewMode ? 'transcript.markStart' : 'audio.markStart',
    shortcutOverrides,
  );
  const endShortcut = actionShortcuts(
    props.reviewMode ? 'transcript.markEnd' : 'audio.markEnd',
    shortcutOverrides,
  );
  const auditionShortcut = actionShortcuts(
    props.reviewMode ? 'transcript.audition' : 'audio.audition',
    shortcutOverrides,
  );
  const cutShortcut = actionShortcuts('audio.cutNext', shortcutOverrides);

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (shortcutContextBlocked(event.nativeEvent)) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-timeline-navigator-slider]')) return;
    if (
      target.closest('[role="slider"]') &&
      !propsRef.current.disabled &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      const step = event.shiftKey ? 1000 : 100;
      if (event.key === 'ArrowLeft') seek(positionMs - step);
      else if (event.key === 'ArrowRight') seek(positionMs + step);
      else if (event.key === 'Home') seek(0);
      else if (event.key === 'End') seek(durationMs);
      else return;
      event.preventDefault();
      return;
    }
    if (!ready || propsRef.current.disabled || propsRef.current.reviewMode) return;
    const action = matchShortcut(event.nativeEvent, shortcutOverrides, [
      'audio.playToggle',
      'audio.markStart',
      'audio.markEnd',
      'audio.audition',
      ...(propsRef.current.variant === 'range' ? [] : (['audio.cutNext'] as const)),
    ]);
    if (!action) return;
    event.preventDefault();
    switch (action) {
      case 'audio.playToggle':
        togglePlayback();
        break;
      case 'audio.markStart':
        mark('start');
        break;
      case 'audio.markEnd':
        mark('end');
        break;
      case 'audio.cutNext':
        cutNext();
        break;
      case 'audio.audition':
        audition();
        break;
    }
  }

  if (!audioUrl)
    return (
      <div className="segment-audio-empty">
        <FileAudio2 size={16} />
        <span>{t('尚未添加音频，无法试听或按波形选区。')}</span>
      </div>
    );

  return (
    <section
      className={
        'audio-alignment-editor' + (variant === 'range' ? ' audio-alignment-editor--range' : '')
      }
      ref={editorRef}
      tabIndex={0}
      aria-label={variant === 'range' ? t('语音转写音频范围') : t('音文对齐工作台')}
      onKeyDown={keyboard}
    >
      {variant === 'editor' ? (
        <div className="alignment-heading">
          <div>
            <h2>{t('音文对齐时间轴')}</h2>
          </div>
          {props.headingAccessory}
          <span className="subtle-count">
            {t('已定位 {0} / {1} 句', undefined, [
              timedCount,
              segments.filter((cue) => !cue.excluded).length,
            ])}
          </span>
        </div>
      ) : null}
      <div className="alignment-toolbar">
        <button
          type="button"
          className="segment-audio-play"
          disabled={!ready}
          aria-label={playing ? t('暂停音频') : t('播放音频')}
          onClick={togglePlayback}
        >
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <span className="alignment-clock">
          <strong className="alignment-playhead">{timestamp(positionMs)}</strong> /{' '}
          {timestamp(durationMs)}
        </span>
        <button
          type="button"
          className="button button--outline button--small"
          onClick={audition}
          disabled={!ready || active?.excluded || !validRange(active, durationMs)}
        >
          <Headphones size={14} />
          {variant === 'range' ? t('试听所选范围') : t('试听当前句')}
        </button>
        {variant === 'editor' ? (
          <>
            {props.reviewMode ? (
              <button
                type="button"
                className="button button--outline button--small"
                onClick={auditionContext}
                disabled={!ready || !validContextRange(props.contextRange, durationMs)}
              >
                <Headphones size={14} />
                {t('试听附近音频')}
              </button>
            ) : null}
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={() => mark('start')}
              disabled={!ready || !active || active.excluded || props.disabled}
            >
              <Flag size={13} />
              {t('标记开始')}
            </button>
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={() => mark('end')}
              disabled={!ready || !active || active.excluded || props.disabled}
            >
              <Flag size={13} />
              {t('标记结束')}
            </button>
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={clearCurrentRange}
              disabled={
                !ready ||
                !active ||
                active.excluded ||
                props.disabled ||
                (active.startMs == null && active.endMs == null)
              }
            >
              <Trash2 size={13} />
              {t('清除本句音频范围')}
            </button>
            {props.onUndo ? (
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={props.onUndo}
                disabled={props.disabled || !props.canUndo}
                data-tooltip={t('撤销（Ctrl+Z / ⌘Z）')}
              >
                <Undo2 size={13} />
                {t('撤销')}
              </button>
            ) : null}
            {props.onRedo ? (
              <button
                type="button"
                className="button button--quiet button--small"
                onClick={props.onRedo}
                disabled={props.disabled || !props.canRedo}
                data-tooltip={t('重做（Ctrl+Shift+Z / Ctrl+Y / ⌘⇧Z）')}
              >
                <Redo2 size={13} />
                {t('重做')}
              </button>
            ) : null}
            {!props.reviewMode ? (
              <button
                type="button"
                className="button button--primary button--small"
                onClick={cutNext}
                disabled={
                  !ready || !active || active.excluded || props.disabled || active.startMs == null
                }
              >
                <Scissors size={14} />
                {t('切到下一句')}
              </button>
            ) : null}
          </>
        ) : null}
        <div className="alignment-tool-control" role="group" aria-label={t('时间轴操作')}>
          <button
            type="button"
            className={timelineTool === 'playhead' ? 'is-active' : ''}
            aria-pressed={timelineTool === 'playhead'}
            disabled={!ready || fallback || props.disabled}
            onClick={() => setTimelineTool('playhead')}
          >
            <MoveHorizontal size={13} />
            {t('移动播放头')}
          </button>
          <button
            type="button"
            className={timelineTool === 'range' ? 'is-active' : ''}
            aria-pressed={timelineTool === 'range'}
            disabled={!ready || fallback || props.disabled}
            onClick={() => setTimelineTool('range')}
          >
            <MousePointer2 size={13} />
            {variant === 'range' ? t('框选转写范围') : t('框选本句范围')}
          </button>
        </div>
        {variant === 'editor' ? (
          <>
            <button
              type="button"
              className={
                'button button--quiet button--small alignment-follow' +
                (followPlayhead ? ' is-active' : '')
              }
              aria-pressed={followPlayhead}
              data-tooltip={
                followPlayhead
                  ? t('播放时自动移动视窗，让播放头保持可见')
                  : t('视窗固定；点击后恢复跟随播放头')
              }
              disabled={!ready || fallback}
              onClick={() => setFollowPlayhead((value) => !value)}
            >
              {t('跟随播放头')}
            </button>
            <div className="alignment-window-control" role="group" aria-label={t('显示范围')}>
              <span>{t('显示范围')}</span>
              {([15, 30, 60, 'full'] as const).map((windowSize) => (
                <button
                  key={windowSize}
                  type="button"
                  className={selectedWindow === windowSize ? 'is-active' : ''}
                  aria-pressed={selectedWindow === windowSize}
                  disabled={!ready || fallback}
                  onClick={() => setDisplayWindow(windowSize)}
                >
                  {windowSize === 'full' ? t('全长') : t('{0} 秒', undefined, [windowSize])}
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
      <div
        className="alignment-waveform-frame"
        // Reserve the drawn height before the waveform decodes, so the layout does not grow later.
        style={fallback ? undefined : { minHeight: waveformHeight + timelineHeight }}
      >
        <div
          ref={waveformRef}
          className={
            'alignment-waveform' +
            (fallback ? ' is-fallback' : '') +
            (timelineTool === 'range' ? ' is-range-selection' : '')
          }
          data-window-seconds={visibleWindowSeconds}
          role="group"
          aria-label={t('音频波形与字幕时间轴')}
          onContextMenu={(event) => {
            const open = propsRef.current.onCueContextMenu;
            const regions = regionsRef.current;
            if (!open || !regions || propsRef.current.disabled) return;
            // Regions live in WaveSurfer's shadow root; the composed path still reaches them.
            const path = event.nativeEvent.composedPath();
            const region = regions
              .getRegions()
              .find((item) => item.element && path.includes(item.element));
            if (!region) return;
            event.preventDefault();
            open(region.id, { x: event.clientX, y: event.clientY });
          }}
          onPointerDown={waveformPointerDown}
          onPointerUp={finishWaveformGesture}
          onPointerCancel={finishWaveformGesture}
        />
        {!ready && !fallback ? (
          // Over the waveform, not in the toolbar, where it could wrap the row while loading.
          <span className="segment-audio-state" role="status">
            <LoaderCircle size={13} className="spin" />
            {t('载入波形 {0}%', undefined, [Math.round(progress)])}
          </span>
        ) : null}
        {!fallback && ready ? (
          <>
            {startMarkerPercent != null ? (
              <div
                className="alignment-cue-point is-start"
                data-testid="cue-start-marker"
                data-time-ms={active?.startMs ?? undefined}
                aria-label={t('本句起点 {0}', undefined, [timestamp(active?.startMs ?? null)])}
                data-tooltip={t('本句起点 {0}', undefined, [timestamp(active?.startMs ?? null)])}
                style={{ left: `${startMarkerPercent}%` }}
              />
            ) : null}
            {endMarkerPercent != null ? (
              <div
                className="alignment-cue-point is-end"
                data-testid="cue-end-marker"
                data-time-ms={active?.endMs ?? undefined}
                aria-label={t('本句终点 {0}', undefined, [timestamp(active?.endMs ?? null)])}
                data-tooltip={t('本句终点 {0}', undefined, [timestamp(active?.endMs ?? null)])}
                style={{ left: `${endMarkerPercent}%` }}
              />
            ) : null}
            {playheadPercent != null ? (
              <div
                className={
                  'alignment-playhead-handle' +
                  (timelineTool === 'range' ? ' is-passive' : '') +
                  (props.disabled ? ' is-disabled' : '')
                }
                role={timelineTool === 'playhead' ? 'slider' : undefined}
                tabIndex={timelineTool === 'playhead' ? (props.disabled ? -1 : 0) : undefined}
                aria-label={timelineTool === 'playhead' ? t('播放头') : undefined}
                aria-valuemin={timelineTool === 'playhead' ? 0 : undefined}
                aria-valuemax={timelineTool === 'playhead' ? durationMs : undefined}
                aria-valuenow={timelineTool === 'playhead' ? positionMs : undefined}
                aria-valuetext={timelineTool === 'playhead' ? timestamp(positionMs) : undefined}
                data-testid="audio-playhead"
                style={{ left: `${playheadPercent}%` }}
                onPointerDown={beginPlayheadDrag}
                onPointerMove={movePlayheadDrag}
                onPointerUp={endPlayheadDrag}
                onPointerCancel={endPlayheadDrag}
              >
                <span className="alignment-playhead-line" />
                <span className="alignment-playhead-grip" aria-hidden="true" />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      {ready && durationMs > 0 && !fallback ? (
        <div
          className="alignment-navigator"
          role="group"
          aria-label={t('时间轴显示范围导航')}
          data-testid="timeline-navigator"
          data-start-ms={visibleRangeMs[0]}
          data-end-ms={visibleRangeMs[1]}
        >
          <span className="alignment-navigator-label" aria-hidden="true">
            {t('全音频')}
          </span>
          <div className="alignment-navigator-track" ref={navigatorTrackRef}>
            <div className="alignment-navigator-baseline" aria-hidden="true" />
            <div
              className="alignment-navigator-thumb"
              role="slider"
              aria-label={t('移动显示范围')}
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={Math.max(0, durationMs - (visibleRangeMs[1] - visibleRangeMs[0]))}
              aria-valuenow={visibleRangeMs[0]}
              aria-valuetext={t('显示 {0} 至 {1}', undefined, [
                timestamp(visibleRangeMs[0]),
                timestamp(visibleRangeMs[1]),
              ])}
              data-testid="timeline-navigator-thumb"
              data-timeline-navigator-slider
              tabIndex={0}
              style={{ left: `${navigatorStartPercent}%`, width: `${navigatorWidthPercent}%` }}
              onPointerDown={(event) => beginNavigatorDrag(event, 'pan')}
              onPointerMove={moveNavigatorDrag}
              onPointerUp={endNavigatorDrag}
              onPointerCancel={endNavigatorDrag}
              onKeyDown={(event) => navigatorKeyDown(event, 'pan')}
            />
            <div
              className="alignment-navigator-handle is-start"
              role="slider"
              aria-label={t('显示范围起点')}
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={Math.max(
                0,
                visibleRangeMs[1] - Math.min(MIN_NAVIGATOR_RANGE_MS, durationMs),
              )}
              aria-valuenow={visibleRangeMs[0]}
              aria-valuetext={timestamp(visibleRangeMs[0])}
              data-testid="timeline-navigator-start"
              data-timeline-navigator-slider
              tabIndex={0}
              style={{ left: `${navigatorStartPercent}%` }}
              onPointerDown={(event) => beginNavigatorDrag(event, 'start')}
              onPointerMove={moveNavigatorDrag}
              onPointerUp={endNavigatorDrag}
              onPointerCancel={endNavigatorDrag}
              onKeyDown={(event) => navigatorKeyDown(event, 'start')}
            />
            <div
              className="alignment-navigator-handle is-end"
              role="slider"
              aria-label={t('显示范围终点')}
              aria-orientation="horizontal"
              aria-valuemin={Math.min(
                durationMs,
                visibleRangeMs[0] + Math.min(MIN_NAVIGATOR_RANGE_MS, durationMs),
              )}
              aria-valuemax={durationMs}
              aria-valuenow={visibleRangeMs[1]}
              aria-valuetext={timestamp(visibleRangeMs[1])}
              data-testid="timeline-navigator-end"
              data-timeline-navigator-slider
              tabIndex={0}
              style={{ left: `${navigatorEndPercent}%` }}
              onPointerDown={(event) => beginNavigatorDrag(event, 'end')}
              onPointerMove={moveNavigatorDrag}
              onPointerUp={endNavigatorDrag}
              onPointerCancel={endNavigatorDrag}
              onKeyDown={(event) => navigatorKeyDown(event, 'end')}
            />
          </div>
        </div>
      ) : !fallback ? (
        // Same row as the navigator while the audio loads, so the editor keeps its final height.
        <div className="alignment-navigator is-pending" aria-hidden="true">
          <span className="alignment-navigator-label">{t('全音频')}</span>
          <div className="alignment-navigator-track">
            <div className="alignment-navigator-baseline" />
          </div>
        </div>
      ) : null}
      {fallback ? (
        <StudioAudio
          ref={audioRef}
          className="segment-audio-native"
          showPlay={false}
          preload="metadata"
          src={audioUrl}
          onLoadedMetadata={(event) => {
            const duration = event.currentTarget.duration;
            if (Number.isFinite(duration)) {
              durationRef.current = Math.round(duration * 1000);
              setDurationMs(durationRef.current);
              setReady(true);
            }
          }}
          onTimeUpdate={(event) => {
            const audio = event.currentTarget;
            updatePlaybackTime(audio.currentTime, (end) => {
              audio.pause();
              audio.currentTime = Math.max(0, end - 1) / 1000;
            });
          }}
          onSeeking={(event) =>
            updatePlaybackTime(event.currentTarget.currentTime, (end) => {
              const audio = event.currentTarget;
              audio.pause();
              audio.currentTime = Math.max(0, end - 1) / 1000;
            })
          }
          onSeeked={(event) =>
            updatePlaybackTime(event.currentTarget.currentTime, (end) => {
              const audio = event.currentTarget;
              audio.pause();
              audio.currentTime = Math.max(0, end - 1) / 1000;
            })
          }
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onError={() => setError('浏览器也无法读取音频，请检查文件。')}
        />
      ) : null}
      {variant === 'range' ? (
        <div className="alignment-current is-review-mode" aria-label={t('转写范围时间')}>
          <span className="alignment-cue-number">{t('转写范围')}</span>
          <div className="alignment-cue-times">
            <span>
              <small>{t('起点')}</small>
              <strong>{timestamp(active?.startMs ?? null)}</strong>
            </span>
            <span>
              <small>{t('终点')}</small>
              <strong>{timestamp(active?.endMs ?? null)}</strong>
            </span>
          </div>
        </div>
      ) : (
        <div className={'alignment-current' + (props.reviewMode ? ' is-review-mode' : '')}>
          {variant === 'editor' && !props.reviewMode ? (
            <button
              type="button"
              className="button button--quiet button--small"
              aria-label={t('上一句')}
              disabled={props.disabled || activeIndex <= 0}
              onClick={() => selectByUser(segments[activeIndex - 1]!.id)}
            >
              <ChevronLeft size={16} />
            </button>
          ) : null}
          <span className="alignment-cue-number">
            {activeIndex >= 0 ? String(activeIndex + 1).padStart(2, '0') : '—'}
          </span>
          <p>{active?.text || t('选择一句原文开始对齐')}</p>
          <div className="alignment-cue-times" aria-label={t('当前句起止时间')}>
            <span>
              <small>{t('起点')}</small>
              <strong>{timestamp(active?.startMs ?? null)}</strong>
            </span>
            <span>
              <small>{t('终点')}</small>
              <strong>{timestamp(active?.endMs ?? null)}</strong>
            </span>
          </div>
          {variant === 'editor' && !props.reviewMode ? (
            <button
              type="button"
              className="button button--quiet button--small"
              aria-label={t('下一句')}
              disabled={props.disabled || activeIndex < 0 || activeIndex >= segments.length - 1}
              onClick={() => selectByUser(segments[activeIndex + 1]!.id)}
            >
              <ChevronRight size={16} />
            </button>
          ) : null}
        </div>
      )}
      {variant === 'editor' ? (
        <div className="alignment-guidance">
          {active?.startOrigin === 'previous'
            ? t('本句起点默认接上一句终点。')
            : active?.startOrigin === 'zero'
              ? t('首句从 0 秒开始，可手动调整。')
              : ''}{' '}
          {timelineTool === 'playhead'
            ? t('拖动波形上的播放头只定位播放位置；要画选区请先切换到“框选本句范围”。')
            : t('拖动波形空白处为当前句画出范围；播放头拖动已暂停。')}{' '}
          {t('拖动字幕块或边界可调整本句区间。')}
          {!props.reviewMode && cutShortcut
            ? t(
                ' 播放到句尾按 {0} 连续切句。',
                ' Press {0} at each sentence end to make consecutive cuts.',
                [cutShortcut],
              )
            : ''}
        </div>
      ) : null}
      {variant === 'editor' ? (
        <div className="alignment-shortcuts">
          {[
            playbackShortcut ? t('{0} 播放 / 暂停', '{0} play / pause', [playbackShortcut]) : '',
            startShortcut ? t('{0} 开始', '{0} start', [startShortcut]) : '',
            endShortcut ? t('{0} 结束', '{0} end', [endShortcut]) : '',
            t(
              '方向键微调播放头 0.1 秒，Shift 加方向键微调 1 秒',
              'Arrows move the playhead by 0.1 sec, and Shift+arrows by 1 sec',
            ),
            !props.reviewMode && cutShortcut
              ? t('{0} 切到下一句', '{0} cut to next sentence', [cutShortcut])
              : '',
            auditionShortcut
              ? t('{0} 试听当前句', '{0} audition current sentence', [auditionShortcut])
              : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      ) : null}
      {error ? (
        <div className="segment-audio-error" role="status">
          {t(error)}
        </div>
      ) : null}
    </section>
  );
}
