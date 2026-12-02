/** Workspace preferences that belong to this browser, not to the material. */
export interface ReviewLayout {
  /** Width of the video column in pixels; null fills the height available to a 16:9 frame. */
  videoWidth: number | null;
}

export interface PlaybackLevel {
  /** Linear gain between 0 and 1. */
  volume: number;
  muted: boolean;
}

/** Narrowest column that keeps the whole control row (speeds, loop, captions, volume) on one line. */
export const MIN_VIDEO_WIDTH = 460;
export const MAX_VIDEO_WIDTH = 1280;

export const defaultReviewLayout: ReviewLayout = { videoWidth: null };
export const defaultPlaybackLevel: PlaybackLevel = { volume: 1, muted: false };

// v1 stored a fixed 420px column that kept the video at thumbnail size; it is deliberately ignored.
const layoutKey = 'listening.transcript-review.layout.v2';
const playbackKey = 'listening.transcript-review.playback.v1';

function parseObject(value: string | null): object | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseReviewLayout(value: string | null): ReviewLayout {
  const parsed = parseObject(value);
  const videoWidth = parsed ? Reflect.get(parsed, 'videoWidth') : null;
  return {
    videoWidth:
      typeof videoWidth === 'number' && Number.isFinite(videoWidth)
        ? Math.round(Math.min(MAX_VIDEO_WIDTH, Math.max(MIN_VIDEO_WIDTH, videoWidth)))
        : null,
  };
}

export function parsePlaybackLevel(value: string | null): PlaybackLevel {
  const parsed = parseObject(value);
  if (!parsed) return defaultPlaybackLevel;
  const volume = Reflect.get(parsed, 'volume');
  const muted = Reflect.get(parsed, 'muted');
  return {
    volume:
      typeof volume === 'number' && Number.isFinite(volume)
        ? Math.min(1, Math.max(0, volume))
        : defaultPlaybackLevel.volume,
    muted: typeof muted === 'boolean' ? muted : defaultPlaybackLevel.muted,
  };
}

/**
 * The video column never grows past what a 16:9 frame can fill at the available height, and
 * always leaves the sentence list its minimum width.
 */
export function resolveVideoWidth(
  preferred: number | null,
  available: { frameHeight: number; mainWidth: number; listMinimum: number },
): { width: number; maximum: number } {
  const fitHeight = Math.floor((Math.max(0, available.frameHeight) * 16) / 9);
  const fitWidth = Math.max(0, available.mainWidth - available.listMinimum);
  const maximum = Math.max(MIN_VIDEO_WIDTH, Math.min(MAX_VIDEO_WIDTH, fitHeight, fitWidth));
  const width = Math.min(maximum, Math.max(MIN_VIDEO_WIDTH, preferred ?? maximum));
  return { width, maximum };
}

function read<T>(key: string, parse: (value: string | null) => T): T {
  try {
    return parse(window.localStorage.getItem(key));
  } catch {
    return parse(null);
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The workspace remains usable when browser storage is unavailable.
  }
}

export const readReviewLayout = () => read(layoutKey, parseReviewLayout);
export const writeReviewLayout = (value: ReviewLayout) => write(layoutKey, value);
export const readPlaybackLevel = () => read(playbackKey, parsePlaybackLevel);
export const writePlaybackLevel = (value: PlaybackLevel) => write(playbackKey, value);
