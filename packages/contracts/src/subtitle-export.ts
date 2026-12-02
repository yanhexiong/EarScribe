export const subtitleExportFormats = [
  'source',
  'translation',
  'bilingual-en-zh',
  'bilingual-zh-en',
] as const;

export type SubtitleExportFormat = (typeof subtitleExportFormats)[number];

export interface SubtitleExportPreview {
  filename: string;
  cueCount: number;
  missingTranslationCount: number;
  invalidTranslationCount: number;
  skippedCount: number;
  missingSegmentIds: string[];
  modelConfigured: boolean;
  sample: string;
}
