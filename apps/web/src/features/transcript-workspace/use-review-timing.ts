import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { AudioAlignmentPlayback } from '../../components/audio-alignment-editor';
import type { EditableTranscriptSegment } from './review-workspace-types';
import type { TimingLine } from './review-timing-panel';
import {
  applyHoldTiming,
  applyTapEnd,
  applyTapTiming,
  readTimingPreferences,
  timingOrder,
  writeTimingPreferences,
  type TimingPreferences,
} from './review-timing';

/** Backspace replays a little before the sentence so the learner hears it coming. */
const REPLAY_LEAD_MS = 1500;

interface ReviewTimingOptions {
  active: boolean;
  segments: EditableTranscriptSegment[];
  activeSegmentId: string;
  durationMs: number | null;
  player: RefObject<AudioAlignmentPlayback | null>;
  /** Seeks now, or as soon as the player exists. */
  seek: (atMs: number) => void;
  positionMs: number;
  playing: boolean;
  playbackRate: number;
  segmentIdRemap: { revisionId: string; map: Record<string, string> } | null;
  onSelect: (id: string) => void;
  /** Records one undoable edit. */
  replace: (next: EditableTranscriptSegment[]) => void;
  setNotice: (notice: string) => void;
  onExit: () => void;
}

function line(segment: EditableTranscriptSegment | undefined): TimingLine | null {
  return segment
    ? { id: segment.id, text: segment.text, startMs: segment.startMs, endMs: segment.endMs }
    : null;
}

/** Text entry keeps its keys; radios, selects and buttons in the panel do not need J or K. */
function typingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('textarea, [role="textbox"]')) return true;
  const input = target.closest('input');
  return Boolean(input && !['radio', 'checkbox', 'range', 'button'].includes(input.type));
}

/**
 * Subtitle-software timing on the review workspace. Every key press is one undoable edit, so
 * autosave and Ctrl+Z treat it like any other boundary change.
 */
export function useReviewTiming(options: ReviewTimingOptions) {
  const [preferences, setPreferencesState] = useState(readTimingPreferences);
  const [holdStartMs, setHoldStartMs] = useState<number | null>(null);
  const holding = holdStartMs != null;
  const holdRef = useRef<{ id: string; atMs: number } | null>(null);
  /** Tap mode: the sentence whose end the next tap (or K) sets. */
  const lastTappedRef = useRef<string | null>(null);
  /** The sentence timing moved to itself; any other change of sentence breaks the tap chain. */
  const movedToRef = useRef<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const latest = useRef({ ...options, preferences });
  latest.current = { ...options, preferences };

  const { active, segments, activeSegmentId, segmentIdRemap } = options;
  const order = timingOrder(segments);
  const index = order.indexOf(activeSegmentId);
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  const timed = order.filter((id) => {
    const segment = byId.get(id);
    return segment?.startMs != null && segment.endMs != null;
  }).length;

  function setPreferences(next: TimingPreferences) {
    setPreferencesState(next);
    writeTimingPreferences(next);
    // Back to the keys: a focused radio or select would otherwise keep Space and arrows.
    requestAnimationFrame(() => panelRef.current?.focus());
  }

  function cancelHold(notice?: string) {
    if (!holdRef.current) return;
    holdRef.current = null;
    setHoldStartMs(null);
    if (notice) latest.current.setNotice(notice);
  }

  // An autosave fork renames every sentence; keep pointing at the same ones.
  useEffect(() => {
    if (!segmentIdRemap) return;
    const rename = (id: string | null) => (id ? (segmentIdRemap.map[id] ?? id) : id);
    lastTappedRef.current = rename(lastTappedRef.current);
    movedToRef.current = rename(movedToRef.current);
    if (holdRef.current) holdRef.current = { ...holdRef.current, id: rename(holdRef.current.id)! };
  }, [segmentIdRemap]);

  useEffect(() => {
    if (activeSegmentId !== movedToRef.current) lastTappedRef.current = null;
    movedToRef.current = null;
  }, [activeSegmentId]);

  useEffect(() => {
    lastTappedRef.current = null;
    if (!active) {
      cancelHold();
      return;
    }
    requestAnimationFrame(() => panelRef.current?.focus());
    const { segments, activeSegmentId, seek, setNotice } = latest.current;
    const ids = timingOrder(segments);
    const byId = new Map(segments.map((segment) => [segment.id, segment]));
    const open = (id: string) => byId.get(id)?.endMs == null;
    // Pick up where timing stopped (a closed tab, yesterday's session): the first sentence still
    // without an end, unless the learner chose an open sentence or a finished transcript.
    const firstOpen = ids.find(open);
    const start =
      ids.includes(activeSegmentId) && (open(activeSegmentId) || !firstOpen)
        ? activeSegmentId
        : (firstOpen ?? ids[0]);
    if (!start) return;
    if (start !== activeSegmentId) moveTo(start);
    const at = ids.indexOf(start);
    const anchor = byId.get(start)?.startMs ?? (at > 0 ? byId.get(ids[at - 1]!)?.endMs : null);
    if (anchor != null) seek(Math.max(0, anchor - REPLAY_LEAD_MS));
    const done = ids.filter((id) => !open(id)).length;
    if (at > 0 && done)
      setNotice(`从第 ${at + 1} 句接着打，前面已有 ${done} 句有时间。点句子表可以换一句开始。`);
  }, [active]);

  // The release can land anywhere on the page, and a lost window never sends it.
  useEffect(() => {
    if (!holding) return;
    const release = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() === 'j') finishHold();
    };
    const lose = () => cancelHold('窗口失去焦点，这次按住没有计时，请重打这句。');
    window.addEventListener('keyup', release);
    window.addEventListener('blur', lose);
    return () => {
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', lose);
    };
  }, [holding]);

  function now() {
    const { player, positionMs, preferences, playbackRate } = latest.current;
    const atMs = player.current?.positionMs() ?? positionMs;
    // The reaction delay is wall-clock time; at 0.75× it covers less of the media.
    return Math.max(0, Math.round(atMs - preferences.latencyMs * playbackRate));
  }

  function moveTo(id: string) {
    movedToRef.current = id;
    latest.current.onSelect(id);
  }

  function advanceFrom(id: string) {
    const ids = timingOrder(latest.current.segments);
    const next = ids[ids.indexOf(id) + 1];
    if (next) moveTo(next);
    else
      latest.current.setNotice(
        latest.current.preferences.mode === 'tap'
          ? '已打到最后一句：说完时按 K 结束它，再按 Esc 退出打轴。'
          : '已打到最后一句，可以按 Esc 退出打轴逐句检查。',
      );
  }

  function finishHold() {
    const hold = holdRef.current;
    if (!hold) return;
    holdRef.current = null;
    setHoldStartMs(null);
    const { segments, durationMs, replace } = latest.current;
    if (!segments.some((segment) => segment.id === hold.id)) return;
    replace(applyHoldTiming(segments, hold.id, hold.atMs, now(), durationMs));
    advanceFrom(hold.id);
  }

  function press() {
    const { segments, activeSegmentId, playing, preferences, replace, setNotice } = latest.current;
    if (!playing) {
      setNotice('先按 Space 播放，听到这句开口时再按 J。');
      return;
    }
    if (!timingOrder(segments).includes(activeSegmentId)) {
      setNotice('这句不参与打轴（已排除或是标题信息），请在句子表里选别的句子。');
      return;
    }
    if (preferences.mode === 'hold') {
      const atMs = now();
      holdRef.current = { id: activeSegmentId, atMs };
      setHoldStartMs(atMs);
      return;
    }
    const previous = lastTappedRef.current === activeSegmentId ? null : lastTappedRef.current;
    replace(applyTapTiming(segments, activeSegmentId, now(), previous));
    lastTappedRef.current = activeSegmentId;
    advanceFrom(activeSegmentId);
  }

  function endTapped() {
    const { segments, durationMs, playing, replace, setNotice } = latest.current;
    const id = lastTappedRef.current;
    if (!id || !playing) {
      setNotice(id ? '先按 Space 播放。' : '还没有点按开始的句子，K 只在点按模式下结束上一句。');
      return;
    }
    const next = applyTapEnd(segments, id, now(), durationMs);
    if (!next) {
      setNotice('离这句开始太近，没有设结束时间。');
      return;
    }
    replace(next);
    lastTappedRef.current = null;
  }

  function stepBack() {
    cancelHold();
    const { segments, activeSegmentId, seek } = latest.current;
    const ids = timingOrder(segments);
    const at = ids.indexOf(activeSegmentId);
    const targetId = at > 0 ? ids[at - 1]! : (ids[0] ?? activeSegmentId);
    const target = segments.find((segment) => segment.id === targetId);
    const before = at > 1 ? segments.find((segment) => segment.id === ids[at - 2]) : undefined;
    // Re-tapping the start also moves the end of the sentence that ran into it.
    lastTappedRef.current =
      before?.endMs != null && target?.startMs != null && before.endMs === target.startMs
        ? before.id
        : null;
    if (targetId !== activeSegmentId) moveTo(targetId);
    if (target?.startMs != null) seek(Math.max(0, target.startMs - REPLAY_LEAD_MS));
  }

  /** Handles a workspace key while timing; true when the key was a timing key. */
  function handleKeyDown(event: KeyboardEvent<HTMLElement>): boolean {
    if (!active || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (typingTarget(event.target)) return false;
    const key = event.key.toLowerCase();
    if (key === 'j') {
      event.preventDefault();
      if (!event.repeat && !holdRef.current) press();
      return true;
    }
    if (key === 'k') {
      event.preventDefault();
      if (!event.repeat && latest.current.preferences.mode === 'tap') endTapped();
      return true;
    }
    if (event.key === 'Backspace') {
      event.preventDefault();
      if (!event.repeat) stepBack();
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (holdRef.current) cancelHold('已取消这次计时。');
      else latest.current.onExit();
      return true;
    }
    return false;
  }

  return {
    panelRef,
    preferences,
    setPreferences,
    holdStartMs,
    handleKeyDown,
    index,
    total: order.length,
    timed,
    previous: line(index > 0 ? byId.get(order[index - 1]!) : undefined),
    current: line(index >= 0 ? byId.get(activeSegmentId) : undefined),
    next: line(index >= 0 ? byId.get(order[index + 1] ?? '') : undefined),
  };
}
