import type { MaterialRevision } from './materials.js';

export type VideoSourceStatus =
  'ready' | 'downloading' | 'downloadable' | 'upload_required' | 'unsupported';

export interface VideoSourceView {
  materialId: string;
  status: VideoSourceStatus;
  /** Shown to the user when the video cannot be used or fetched. */
  reason: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  sourceUrl: string | null;
  /** Running `video_fetch` task, when status is `downloading`. */
  fetchJobId: string | null;
}

/** First autosave from a published revision forks once and returns its segment identity mapping. */
export interface AutosaveRevisionResult {
  revision: MaterialRevision;
  segmentIdMap: Record<string, string>;
  forked: boolean;
}

/** Fractions of the frame, 0–1, measured from the top-left corner. */
export interface SubtitleRegion {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type SubtitleLineFilter = 'english' | 'all';

export type SubtitleOcrEngineKind = 'api' | 'local_english' | 'local_bilingual';

export interface SubtitleOcrPreviewInput {
  engine?: SubtitleOcrEngineKind;
  region: SubtitleRegion;
  lineFilter: SubtitleLineFilter;
  timestampsMs: number[];
}

export interface SubtitleOcrPreviewLine {
  /** Pixel bounds in the OCR crop; absent for text-only/vision providers. */
  bounds?: { left: number; top: number; right: number; bottom: number };
  text: string;
  /** Exact OCR line before automatic whitespace restoration. */
  rawText?: string;
  /** Local OCR word extents (crop pixels); lets cleanup trim background glued to a caption. */
  wordSpans?: { text: string; left: number; right: number }[];
  language: 'en' | 'zh' | 'other';
  confidence: number | null;
  /** False when the line filter drops it (for example the Chinese line of bilingual subtitles). */
  kept: boolean;
  /** Local bilingual geometry review; raw text and boxes remain visible even when excluded. */
  translationEvidence?: {
    useAsTranslation: boolean;
    needsReview: boolean;
    reasons: ('small_unpaired_background' | 'mixed_script_prefix' | 'low_confidence_caption_row')[];
  };
  /** Offsets are relative to this line; suggestions never silently replace OCR text. */
  spellingIssues?: TranscriptSpellingIssue[];
}

export interface TranscriptSpellingIssue {
  startOffset: number;
  endOffset: number;
  original: string;
  kind: 'joined_words' | 'possible_spelling';
  suggestions: string[];
}

export interface TranscriptSpellingCheck {
  engine: 'nspell-dictionary-en';
  checkedWordCount: number;
  issues: TranscriptSpellingIssue[];
}

export interface RevisionSpellingCheck extends TranscriptSpellingCheck {
  revisionId: string;
  revisionVersion: number;
}

export interface SubtitleOcrPreviewFrame {
  /** Original recognition timestamp; reused frames are not independent word votes. */
  recognitionAtMs?: number;
  /** Additional physical frame used for evidence only, not a new timing sample. */
  observationOnly?: boolean;
  /** Local change detector group; raw timestamps and OCR lines remain independent. */
  visualGroupStartMs?: number;
  atMs: number;
  /** Cropped region image as the OCR engine saw it. */
  cropUrl: string | null;
  lines: SubtitleOcrPreviewLine[];
}

export interface SubtitleOcrPreview {
  inference?: import('./local-inference.js').InferenceDiagnostics;
  engine: string;
  frames: SubtitleOcrPreviewFrame[];
  warnings: string[];
  performance?: { elapsedMs: number; processedFrames: number; secondsPerFrame: number };
}

export interface SubtitleOcrPerformance {
  engine: SubtitleOcrEngineKind;
  secondsPerFrame: number;
  skipRatio: number;
  sampledFrames: number;
  observedAt: string;
}

/** Configuration and measured timings, never credentials or invented provider prices. */
export interface TranscriptCapabilities {
  ocr: {
    local: { configured: boolean; reason: string | null };
    api: { configured: boolean; model: string | null };
    performance: SubtitleOcrPerformance | null;
  };
  speech: {
    configured: boolean;
    model: string | null;
    localConfigured: boolean;
    reason: string | null;
    secondsPerAudioSecond: number | null;
    pricePerMinuteCny: number | null;
    /** Local installation is independent of any cloud key. */
    local?: {
      configured: boolean;
      reason: string | null;
    };
  };
}

export interface SubtitleRegionDetection {
  region: SubtitleRegion | null;
  confidence: number;
  sampledFrames: number;
  framesWithText: number;
  warnings: string[];
}

export interface SubtitleOcrTaskInput {
  keepTranslations?: boolean;
  translation?: import('./translation-import.js').TranslationImportOptions;
  engine?: SubtitleOcrEngineKind;
  materialId: string;
  /** Revision whose metadata/exclusions the new revision starts from; null for none. */
  baseRevisionId: string | null;
  region: SubtitleRegion;
  lineFilter: SubtitleLineFilter;
  sampleFps: 2 | 4 | 8;
  rangeStartMs: number | null;
  rangeEndMs: number | null;
  /** `sentence` re-joins subtitle cues into full sentences; `cue` keeps one cue per segment. */
  segmentation: 'sentence' | 'cue';
  /** `align` refines cue times with local forced alignment; `subtitle` keeps on-screen times. */
  timing: 'align' | 'subtitle';
  /** Bilingual subtitles: store the Chinese line as the sentence's translation (FE-03). */
  chineseAsTranslation: boolean;
  /** Playback margin around acoustic evidence; 0 disables, default 80/120 ms. */
  boundaryPadding?: { startMs: number; endMs: number };
}

export interface SubtitleOcrTaskOutput {
  inference?: import('./local-inference.js').InferenceDiagnostics;
  alignmentInference?: import('./local-inference.js').InferenceDiagnostics;
  /** Local selection statistics, not provider call counts or OCR accuracy. */
  keyframes?: {
    sampledFrames: number;
    selectedFrames: number;
    extractionMs: number;
    selectionMs: number;
    threshold: number;
  };
  revisionId: string;
  cueCount: number;
  segmentCount: number;
  lowConfidenceCount: number;
  /** Timing review is independent of OCR character confidence. */
  timingReviewCount?: number;
  /** Focused acoustic warnings; does not replace explicit transcript confirmation. */
  listeningReviewCount?: number;
  alignmentEngine?: string;
  alignmentModelSha256?: string;
  /** Sentences that received a translation from the Chinese subtitle line. */
  translationCount: number;
  warnings: string[];
  /** Offsets refer to the new revision's correctedText at creation time. */
  spellingCheck?: TranscriptSpellingCheck;
  /** Number of joined tokens whose missing spaces were restored before sentence splitting. */
  spacingRepairCount?: number;
}

export interface ShelfExportOptions {
  /** Explicit export root; null means the entire shelf. Legacy clients may omit it. */
  rootEntryId?: string | null;
  /** Units to export, in catalog order. Sections are expanded by the frontend. */
  entryIds: string[];
  /** `cloze` prints the published exercise; `sentence` asks for every sentence in full. */
  mode: 'cloze' | 'sentence';
  /** Units without a published exercise in cloze mode. */
  missingExercise: 'skip' | 'sentence';
  split: ShelfExportSplit;
  audio: {
    /** Omit audio files when exporting a document-only handout. Defaults to true. */
    enabled?: boolean;
    /** Silence after every sentence, for writing. 0 keeps the original pacing. */
    pauseSeconds: number;
    repeat: 1 | 2 | 3;
    speed: number;
    /** Also include each part's original-speed audio without pauses. */
    includeOriginal: boolean;
    /** Also include one file per sentence. */
    sentenceClips: boolean;
  };
  document: {
    format: 'docx' | 'pdf';
    title: string;
    answers: 'appendix' | 'after_each' | 'separate';
    includeTranscript: boolean;
    layout?: 'sentences' | 'passage';
  };
  translation: ShelfExportTranslation;
}

/**
 * How the selected units become dictations.
 * - `unit`: one per unit.
 * - `section`: one per catalog section at `level` (1 = top level, `deepest` = the unit's own
 *   section); units outside such a section stay on their own.
 * - `duration`: consecutive units are packed into parts of roughly `targetMinutes` of source audio
 *   and longer units are split, always between sentences.
 * - `daily`: consecutive units are packed according to their daily-plan estimated minutes; units
 *   longer than a day are split between sentences.
 * `maxMinutes` additionally splits any part that is longer, between sentences.
 */
export type ShelfExportSplit =
  | { kind: 'unit'; maxMinutes: number | null }
  | { kind: 'section'; level: number | 'deepest'; maxMinutes: number | null }
  | { kind: 'duration'; targetMinutes: number; crossSections: boolean }
  | { kind: 'daily'; minutesPerDay: number; crossSections: boolean };

export interface ShelfExportTranslation {
  /** `answers`: translations in the answer key only; `handout`: also under each dictation sentence. */
  include: 'none' | 'answers' | 'handout';
  /** Missing translations: fill them with the text model (saved to the material) or leave blank. */
  missing: 'model' | 'blank';
  /** `interleaved`: translation below each sentence; `columns`: English and Chinese side by side. */
  layout: 'interleaved' | 'columns';
}

export interface ShelfExportPlanPart {
  index: number;
  title: string;
  sectionPath: string[];
  /** Distinct full chapter paths covered by this part. Populated for daily plans. */
  sectionPaths?: string[][];
  /** Units (fully or partly) covered by this part, in catalog order. */
  entryIds: string[];
  mode: 'cloze' | 'sentence';
  sentenceCount: number;
  /** Sentences that already have a Chinese translation. */
  translatedCount: number;
  blankCount: number;
  /** Source audio covered by this part. */
  sourceDurationMs: number;
  /** Exported track length after pauses, repeats and speed. */
  audioDurationMs: number;
  audioFileName: string;
}

export interface ShelfExportPlan {
  parts: ShelfExportPlanPart[];
  /** Export defaults derived from learner settings. */
  defaults?: { minutesPerDay: number };
  skipped: Array<{ entryId: string; title: string; reason: string }>;
  totalAudioMs: number;
  /** Null when translations are not requested. */
  translation: { missingCount: number; modelConfigured: boolean } | null;
  warnings: string[];
}

export interface ShelfExportRecord {
  id: string;
  shelfId: string;
  jobId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  title: string;
  createdAt: string;
  completedAt: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  partCount: number;
  error: string | null;
}

/* ---------- FE-03 句子中文翻译 ---------- */

export type TranslationSource = 'subtitle' | 'model' | 'user';

export type TranslationOrigin =
  | { kind: 'subtitle_file'; fileName: string }
  | { kind: 'caption_track'; trackLanguage: string }
  | { kind: 'ocr' }
  | { kind: 'model'; model: string }
  | { kind: 'user' };

export interface TranslationCarryoverSummary {
  carriedCount: number;
  droppedCount: number;
}

export interface SegmentTranslation {
  segmentId: string;
  text: string;
  source: TranslationSource;
  /** Absent on legacy rows; the source field still identifies subtitle/model/user. */
  origin?: TranslationOrigin | null;
  version: number;
  updatedAt: string;
}

export interface RevisionTranslations {
  revisionId: string;
  language: 'zh-CN';
  items: SegmentTranslation[];
  model: { configured: boolean; name: string | null };
}

export interface GenerateTranslationsInput {
  /** `missing` fills sentences without a translation; `model` also redoes earlier AI ones. */
  scope: 'missing' | 'model';
  /** Limit to these sentences; omitted means the whole revision. */
  segmentIds?: string[];
  /** Explicit subtitle scopes may include cues excluded from exercises. */
  includeExcluded?: boolean;
}

export interface GenerateTranslationsOutput {
  translatedCount: number;
  skippedCount: number;
  warnings: string[];
}

export interface StoredSegmentTranslation extends SegmentTranslation {
  revisionId: string;
}

export type MaterialRevisionSummary = Pick<
  MaterialRevision,
  'id' | 'revisionNumber' | 'version' | 'status' | 'parentRevisionId' | 'createdAt'
>;
