/** Versioned, declarative processing rules shared by all text ingestion adapters. */
export interface TextCleanupRule {
  id: string;
  name: string;
  enabled: boolean;
  scope: 'document_start' | 'segment_start';
  match: {
    type: 'prefix' | 'leading_lines' | 'speaker_header';
    text?: string;
    lineCount?: number;
  };
  metadataKey: string;
}

export interface TextProcessingConfig {
  schemaVersion: 1;
  version: number;
  /** Maximum English word count before comma boundaries may be used for subdivision. */
  maxSentenceWords?: number;
  splitOnCommas: boolean;
  rules: TextCleanupRule[];
  audio?: AudioProcessingConfig;
}

export interface AudioProcessingConfig {
  enabled: boolean;
  minSilenceMs: number;
  noiseDb: number;
  paddingMs: number;
  defaultAction: 'skip' | 'keep';
}

/** Per-material segmentation and audio-analysis settings captured by processing tasks. */
export interface MaterialProcessingOptions {
  splitOnCommas: boolean;
  maxSentenceWords: number;
  audio?: AudioProcessingConfig;
}

export const defaultAudioProcessingConfig: AudioProcessingConfig = {
  enabled: true,
  minSilenceMs: 3000,
  noiseDb: -40,
  paddingMs: 200,
  defaultAction: 'skip',
};

export interface SegmentMetadata {
  key: string;
  value: string;
  ruleId: string;
  ruleVersion: number;
}

export const defaultTextProcessingConfig: TextProcessingConfig = {
  schemaVersion: 1,
  version: 1,
  maxSentenceWords: 25,
  splitOnCommas: true,
  rules: [
    {
      id: 'speaker-heading',
      name: '将说话人 / 地区标题转为元数据',
      enabled: true,
      scope: 'segment_start',
      match: { type: 'speaker_header' },
      metadataKey: 'speaker',
    },
  ],
};
