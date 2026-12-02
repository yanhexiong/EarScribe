import { LOCAL_SPEECH_MODEL_IDS } from './local-speech.js';

export const FFMPEG_SOURCES = ['auto', 'npmmirror', 'gyan'] as const;
export interface ComponentSettings {
  downloadSource: string;
  pythonIndex: string | null;
  ffmpegSource: string;
}

export const COMPONENT_IDS = [
  'ffmpeg',
  'yt-dlp',
  'local-runtime',
  'subtitle-ocr',
  'english-ctc',
  'echogarden',
  'pdf-export',
  ...LOCAL_SPEECH_MODEL_IDS,
] as const;
export type ComponentId = (typeof COMPONENT_IDS)[number];

export interface ComponentView {
  id: ComponentId;
  source: 'missing' | 'system' | 'managed';
  downloadBytes: number | null;
  installedBytes: number | null;
  path: string | null;
  jobId: string | null;
  removable: boolean;
  installNotice?: string;
}

export type ImportCapabilityId =
  | 'video-import'
  | 'local-media'
  | 'subtitle-ocr'
  | 'local-asr'
  | 'english-ctc'
  | 'document-extraction'
  | 'document-ocr'
  | 'document-export';

export interface ImportCapabilityDependency {
  id: string;
  title: string;
  status: 'ready' | 'missing' | 'installing' | 'configuration_required';
  componentId?: ComponentId;
  jobId?: string | null;
  downloadBytes?: number | null;
  installNotice?: string;
}

export interface ImportCapabilityView {
  id: ImportCapabilityId;
  title: string;
  status: ImportCapabilityDependency['status'];
  dependencies: ImportCapabilityDependency[];
  settingsPath: string;
}
