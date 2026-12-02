import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';

export interface ClipRange {
  startMs: number;
  endMs: number;
}

interface ActiveClip {
  id: string;
  range: ClipRange;
  token: number;
  cleanup?: () => void;
}

const playbackError = '音频暂时无法播放，请重试。';
// Stop a pending clip synchronously; a later play event arrives too late to protect its replacement.
// Metadata-pending clips have not emitted play yet; a newer request must stop them synchronously.
const activeClipStops = new Set<() => void>();

function clearScheduledFrame(frameRef: MutableRefObject<number | null>): void {
  if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  frameRef.current = null;
}

interface ActiveClipEvents {
  audio: HTMLAudioElement;
  active: ActiveClip;
  isCurrent: () => boolean;
  beginPlayback: () => void;
  finish: (token: number) => void;
  fail: () => void;
}

function attachActiveClipEvents(input: ActiveClipEvents): void {
  const { audio, active, isCurrent, beginPlayback, finish, fail } = input;
  const onLoadedMetadata = () => {
    if (!isCurrent()) return;
    beginPlayback();
  };
  const onTimeUpdate = () => {
    if (isCurrent() && audio.currentTime * 1000 >= active.range.endMs) finish(active.token);
  };
  const onEnded = () => {
    if (isCurrent()) finish(active.token);
  };
  const onError = () => {
    if (isCurrent()) fail();
  };
  const stopThisClip = () => finish(active.token);
  audio.addEventListener('timeupdate', onTimeUpdate);
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('error', onError);
  audio.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
  active.cleanup = () => {
    active.cleanup = undefined;
    activeClipStops.delete(stopThisClip);
    audio.removeEventListener('timeupdate', onTimeUpdate);
    audio.removeEventListener('ended', onEnded);
    audio.removeEventListener('error', onError);
    audio.removeEventListener('loadedmetadata', onLoadedMetadata);
  };
  activeClipStops.add(stopThisClip);
  if (audio.error !== null) {
    try {
      // A hidden audio element may have failed during preload before this clip existed.
      audio.load();
    } catch {
      fail();
      return;
    }
  }
  if (audio.error === null && audio.readyState >= HTMLMediaElement.HAVE_METADATA) beginPlayback();
}

/** Coordinates exact sentence playback through one media element for this view. */
export function useClipPlayer(mediaUrl: string | null) {
  const audioNodeRef = useRef<HTMLAudioElement | null>(null);
  const activeRef = useRef<ActiveClip | null>(null);
  const tokenRef = useRef(0);
  const frameRef = useRef<number | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const finish = useCallback((token: number) => {
    const active = activeRef.current;
    if (!active || active.token !== token) return;
    activeRef.current = null;
    tokenRef.current += 1;
    active.cleanup?.();
    clearScheduledFrame(frameRef);
    audioNodeRef.current?.pause();
    setPlayingId(null);
  }, []);

  const stop = useCallback(() => {
    const active = activeRef.current;
    if (active) finish(active.token);
    else {
      tokenRef.current += 1;
      clearScheduledFrame(frameRef);
      audioNodeRef.current?.pause();
      setPlayingId(null);
    }
    setError('');
  }, [finish]);

  const audioRef = useCallback(
    (audio: HTMLAudioElement | null) => {
      const previous = audioNodeRef.current;
      if (previous && previous !== audio) {
        const active = activeRef.current;
        if (active) finish(active.token);
        else previous.pause();
      }
      audioNodeRef.current = audio;
    },
    [finish],
  );

  const toggleClip = useCallback(
    (id: string, range: ClipRange) => {
      if (activeRef.current?.id === id) {
        stop();
        return;
      }

      stop();
      const audio = audioNodeRef.current;
      if (
        !audio ||
        !mediaUrl ||
        !Number.isFinite(range.startMs) ||
        !Number.isFinite(range.endMs) ||
        range.endMs <= range.startMs
      ) {
        setError(playbackError);
        return;
      }

      for (const stopOtherClip of activeClipStops) stopOtherClip();
      for (const media of document.querySelectorAll<HTMLAudioElement | HTMLVideoElement>(
        'audio, video',
      ))
        if (media !== audio) media.pause();

      const token = ++tokenRef.current;
      const active: ActiveClip = { id, range, token };
      activeRef.current = active;
      setPlayingId(id);
      setError('');

      const isCurrent = () => activeRef.current?.token === token;
      let began = false;
      const fail = () => {
        if (!isCurrent()) return;
        finish(token);
        setError(playbackError);
      };

      const checkEnd = () => {
        if (!isCurrent()) return;
        if (audio.currentTime * 1000 >= range.endMs) {
          finish(token);
          return;
        }
        frameRef.current = requestAnimationFrame(checkEnd);
      };

      const beginPlayback = () => {
        if (!isCurrent() || began) return;
        began = true;
        try {
          audio.currentTime = range.startMs / 1000;
          void Promise.resolve(audio.play()).then(
            () => {
              if (isCurrent()) checkEnd();
              else if (!activeRef.current) audio.pause();
            },
            () => {
              if (isCurrent()) fail();
              else if (!activeRef.current) audio.pause();
            },
          );
        } catch {
          fail();
        }
      };

      attachActiveClipEvents({ audio, active, isCurrent, beginPlayback, finish, fail });
    },
    [finish, mediaUrl, stop],
  );

  useEffect(() => {
    const stopForOtherPlayback = (event: Event) => {
      if (event.target !== audioNodeRef.current && activeRef.current) stop();
    };
    const stopForPause = (event: Event) => {
      const active = activeRef.current;
      const audio = audioNodeRef.current;
      if (event.target === audio && active && audio?.paused) finish(active.token);
    };
    document.addEventListener('play', stopForOtherPlayback, true);
    document.addEventListener('pause', stopForPause, true);
    return () => {
      document.removeEventListener('play', stopForOtherPlayback, true);
      document.removeEventListener('pause', stopForPause, true);
      stop();
    };
  }, [mediaUrl, finish, stop]);

  return { audioRef, playingId, error, toggleClip, stop };
}
