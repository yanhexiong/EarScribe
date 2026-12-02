export type AudioRegionKind = 'silence' | 'narration' | 'manual';
export type AudioRegionAction = 'skip' | 'keep';

/** A half-open interval on the original media timeline, measured in milliseconds. */
export interface AudioRegion {
  id: string;
  startMs: number;
  endMs: number;
  kind: AudioRegionKind;
  action: AudioRegionAction;
  origin: 'detected' | 'user';
  label: string | null;
}

export interface AudioRegionDetectionSettings {
  algorithm: 'ffmpeg-silencedetect';
  noiseDb: number;
  minimumSilenceMs: number;
  paddingMs: number;
}

/** Detection returns version 0; persistence adapters assign the first stored version. */
export interface AudioRegionAnalysisReport {
  mediaId: string;
  durationMs: number;
  version: number;
  detectedAt: string;
  /** False for a manually created policy that has not had a waveform scan yet. */
  analysisComplete?: boolean;
  settings: AudioRegionDetectionSettings;
  regions: AudioRegion[];
}

/** Progress is safe to retain in a task checkpoint. */
export interface AudioRegionDetectionProgress {
  stage: 'starting' | 'scanning' | 'complete';
  progress: number | null;
  processedMs: number | null;
  durationMs: number;
}
