/** Review playback boundaries with the target answer concealed before submission. */
export interface ReviewCue {
  id: string;
  clozeText: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
  playbackStartMs?: number | null;
  playbackEndMs?: number | null;
  hiddenWordCount: number;
  timing: 'aligned' | 'segment' | 'unavailable';
  alignmentExpired?: boolean;
}
