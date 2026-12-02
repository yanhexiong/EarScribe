import type { SubtitleOcrEngineKind, SubtitleRegion } from './authoring.js';

export type TranslationImportOverwrite =
  'empty_only' | 'replace_subtitle_and_model' | 'replace_all';

/** Ways to add Chinese subtitles as an independent translation layer. */
export type TranslationImportSource =
  | { kind: 'subtitle_file'; fileName: string; text: string }
  | {
      kind: 'caption_track';
      trackLanguage: string;
      bucket: 'subtitles' | 'automatic_captions';
      format: string;
    }
  | {
      kind: 'ocr';
      engine: Exclude<SubtitleOcrEngineKind, 'local_english'>;
      region: SubtitleRegion;
      sampleFps: 2 | 4 | 8;
      rangeStartMs: number | null;
      rangeEndMs: number | null;
    };

export interface TranslationImportOptions {
  source: TranslationImportSource;
  overwrite?: TranslationImportOverwrite;
}

export interface TranslationImportCapabilities {
  subtitleFile: { available: true };
  captionTrack: {
    available: boolean;
    sourceUrl: string | null;
    requiresProbe: boolean;
    reason: string | null;
  };
  ocr: { available: boolean; reason: string | null };
}

export interface TranslationImportCue {
  text: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
}

export interface TranslationImportTaskInput extends TranslationImportOptions {
  revisionId: string;
  expectedTranslationVersions?: Record<string, number | null>;
  expectedRevisionVersion?: number;
}

export interface TranslationImportTaskOutput {
  revisionId: string;
  filledCount: number;
  replacedCount: number;
  keptCount: number;
  /** Rows changed after the acquisition snapshot; they are left untouched. */
  conflictCount: number;
  noCueCount: number;
  unmatchedCues: TranslationImportCue[];
}

export interface TranslationImportCueAssignment {
  segmentId: string;
  text: string;
}

export interface TranslationImportMapping {
  assignments: TranslationImportCueAssignment[];
  unmatchedCues: TranslationImportCue[];
  noCueSegmentIds: string[];
}

export interface TranslationAcquisitionOptions {
  translation?: TranslationImportOptions;
  keepTranslations?: boolean;
}

export type TranslationImportUnmatchedCue = TranslationImportCue;

/** Versions captured before expensive subtitle fetching/OCR starts. */
export interface TranslationImportSnapshot {
  revisionId: string;
  revisionVersion: number;
  translationVersions: Record<string, number | null>;
}
