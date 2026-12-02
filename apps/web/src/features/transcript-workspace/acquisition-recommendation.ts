import type { VideoCaptionProbeResult } from '@listening/contracts';

export type AcquisitionChoice = 'ocr' | 'speech' | 'existing-text';

export interface AcquisitionInputs {
  hasAudio: boolean;
  hasVideo: boolean;
  hasTranscript: boolean;
  hasImageSubtitles: boolean | null;
  captionProbe: VideoCaptionProbeResult | null;
}

export function recommendAcquisition({
  hasAudio,
  hasVideo,
  hasTranscript,
  hasImageSubtitles,
  captionProbe,
}: AcquisitionInputs): AcquisitionChoice | null {
  if (hasTranscript) return 'existing-text';
  if (hasImageSubtitles === true) return 'ocr';
  if (hasImageSubtitles === false) return hasAudio ? 'speech' : 'existing-text';
  // Caption tracks and picture text are separate signals; do not infer either from the other.
  if (hasVideo) return null;
  if (captionProbe?.selected) return hasAudio ? 'speech' : 'existing-text';
  return hasAudio ? 'speech' : 'existing-text';
}

export function acquisitionProbeLabel(result: VideoCaptionProbeResult | null): string {
  if (!result) return '尚未检查平台字幕轨';
  if (result.selected) {
    const track = result.inventory.find(
      (item) => item.trackLanguage === result.selected?.trackLanguage,
    );
    return (
      '发现' +
      (track?.bucket === 'subtitles' ? '人工' : 'AI') +
      '字幕轨' +
      (track?.language ? ' · ' + track.language : '')
    );
  }
  if (result.status === 'no_captions') return '平台没有字幕轨；视频画面仍可能带有内嵌字幕';
  if (result.status === 'login_required') return '平台要求登录，仍可识别视频画面中的字幕';
  if (result.status === 'language_unavailable') return '没有找到所选语言的字幕轨';
  return result.diagnostic || '未发现可导入的字幕轨';
}
