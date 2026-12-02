import { useEffect, useState } from 'react';
import type { AudioRegionAnalysisReport } from '@listening/contracts';
import { audioSkipTarget } from '@listening/domain/audio-playback';
import { processingRequest } from '../api/processing';

export function useAudioRegions(mediaId?: string | null) {
  const [report, setReport] = useState<AudioRegionAnalysisReport | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setReport(null);
    setError('');
    if (mediaId)
      void processingRequest<AudioRegionAnalysisReport | null>(
        `/media/${encodeURIComponent(mediaId)}/regions`,
        { signal: controller.signal },
      )
        .then((value) => {
          if (!controller.signal.aborted) setReport(value);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError('未能读取跳过区间，当前播放原始音频。');
        });
    return () => controller.abort();
  }, [mediaId]);
  function apply(audio: HTMLAudioElement, boundaryMs = Infinity, bypass = false) {
    if (bypass || !enabled || audio.paused || !report || report.mediaId !== mediaId) return false;
    const end = Math.min(
      boundaryMs,
      Number.isFinite(audio.duration) ? audio.duration * 1000 : Infinity,
    );
    const target = audioSkipTarget(report.regions, audio.currentTime * 1000, end);
    if (target === null) return false;
    audio.currentTime = target / 1000;
    if (target >= end) audio.pause();
    return true;
  }
  return { report, enabled, setEnabled, error, apply };
}
