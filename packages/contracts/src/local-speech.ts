import type { MaterialProcessingOptions } from './text-processing.js';
import type { TranslationImportOptions } from './translation-import.js';
import type { ComponentSettings } from './components.js';
import type { InferenceDiagnostics } from './local-inference.js';

export const LOCAL_SPEECH_MODEL_IDS = ['small.en', 'large-v3-turbo'] as const;
export type LocalSpeechModelId = (typeof LOCAL_SPEECH_MODEL_IDS)[number];

export interface LocalSpeechModelView {
  id: LocalSpeechModelId;
  name: string;
  sizeBytes: number;
  downloadedBytes: number;
  state: 'missing' | 'partial' | 'downloading' | 'ready';
  downloadJobId: string | null;
  secondsPerAudioSecond: number;
}

export interface LocalSpeechSettings extends ComponentSettings {
  runtime: { configured: boolean; reason: string | null };
  models: LocalSpeechModelView[];
}

export interface LocalTranscriptionInput {
  keepTranslations?: boolean;
  translation?: TranslationImportOptions;
  materialId: string;
  baseRevisionId?: string;
  modelId: LocalSpeechModelId;
  startMs: number;
  endMs: number;
  language?: 'en' | 'zh' | 'auto';
  processingOptions?: Partial<MaterialProcessingOptions>;
}

export interface LocalTranscriptionOutput {
  materialId: string;
  revisionId: string;
  segmentCount: number;
  model: string;
  needsReview: true;
  inference?: InferenceDiagnostics;
  alignmentInference?: InferenceDiagnostics;
}

/** Material identity is carried in the HTTP path; queued tasks retain the full input. */
export type LocalTranscriptionRequest = Omit<LocalTranscriptionInput, 'materialId'>;
