import type { EntityId } from './common.js';

export interface LearningPreferences {
  playbackRate: number;
  reviewBatchSize: number;
  defaultClozeRatio: number;
  autoSave: boolean;
}

export interface ServiceSettings {
  preferences: LearningPreferences;
  runtime: { ffmpegAvailable: boolean; localAlignmentAvailable?: boolean };
  desktop?: { dataDirectory: string };
}

export interface LearnerSettings {
  learnerId: EntityId;
  interfaceLanguage: string;
  englishLevel: string | null;
  interests: string[];
  playbackRate: number;
  reviewBatchSize: number;
}

export * from './shortcuts.js';
