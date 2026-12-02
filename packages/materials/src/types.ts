import type { ClozeSelection, NewSegmentInput, SegmentMetadata } from '@listening/contracts';

export type { NewSegmentInput };

export interface TranscriptIssue {
  code:
    | 'invalid_timestamp'
    | 'invalid_range'
    | 'out_of_order'
    | 'overlapping_cues'
    | 'missing_cue_text'
    | 'alignment_mismatch'
    | 'alignment_too_large'
    | 'invalid_word_timing';
  message: string;
  segmentOrdinal: number | null;
}

export interface ParsedTranscript {
  text: string;
  segments: NewSegmentInput[];
  issues: TranscriptIssue[];
}

export interface TimedWord {
  word: string;
  startMs: number;
  endMs: number;
  confidence?: number | null;
}

export interface AlignmentResult extends ParsedTranscript {
  matchedWordCount: number;
  sourceWordCount: number;
  timedWordCount: number;
  unmatchedSourceTokens: string[];
  unmatchedTranscriptTokens: string[];
  needsReview: boolean;
}

export interface ClozeCandidate {
  startOffset: number;
  endOffset: number;
  answer: string;
  hiddenWordCount: number;
  reason: 'rule' | 'model' | 'user';
  selection?: ClozeSelection;
}

export interface RejectedClozeCandidate {
  candidate: unknown;
  reason: 'invalid_shape' | 'invalid_range' | 'answer_mismatch' | 'overlap';
}

export interface ClozeValidationResult {
  accepted: ClozeCandidate[];
  rejected: RejectedClozeCandidate[];
}

export interface ClozeGenerationInput {
  text: string;
  options: RuleClozeOptions;
}

export interface ClozeGenerationResult {
  candidates: ClozeCandidate[];
  generator: string;
}

export interface ClozeGeneratorPort {
  generate(input: ClozeGenerationInput): Promise<ClozeGenerationResult>;
}

export interface RuleClozeOptions {
  mode?: 'comprehensive' | 'vocabulary' | 'listening_discrimination' | 'manual';
  targetHiddenWordRatio?: number;
  preferredPhrases?: string[];
  weakTerms?: string[];
  avoidTerms?: string[];
  maxBlanks?: number;
}

export type TextDocumentFormat = 'text' | 'srt' | 'vtt' | 'ass' | 'html' | 'pdf' | 'epub';
export type TextDocumentInputFormat = TextDocumentFormat | 'auto';
export type SegmentAlignmentStatus = 'aligned' | 'manual' | 'needs_review' | 'unmatched';

export interface TextParseInput {
  format: TextDocumentInputFormat;
  mimeType?: string | null;
  filename?: string | null;
  sourceUrl?: string | null;
  contentSelector?: string | null;
  contentExcludeSelectors?: string[];
  pdfPages?: { start: number; end: number; omitNumericFooters?: boolean };
  omitPdfLeadingHeadings?: readonly string[];
  documentId?: string;
  content: string | Uint8Array;
  maxInputBytes?: number;
}

export type SourceAnchorKind =
  'document' | 'paragraph' | 'subtitle_cue' | 'html_element' | 'pdf_page' | 'epub_spine_item';

export interface SourceAnchor {
  kind: SourceAnchorKind;
  ordinal: number | null;
  sourceId: string | null;
  pageNumber: number | null;
  href: string | null;
  startOffset: number | null;
  endOffset: number | null;
}

export interface ParsedChapter {
  id: string;
  title: string | null;
  ordinal: number;
  startOffset: number;
  endOffset: number;
  sourceAnchor: SourceAnchor;
}

export interface ParsedParagraph {
  id: string;
  chapterId: string;
  ordinal: number;
  startOffset: number;
  endOffset: number;
  sourceAnchor: SourceAnchor;
}

export interface ParsedTextSegment {
  id: string;
  chapterId: string;
  paragraphId: string;
  ordinal: number;
  text: string;
  startOffset: number;
  endOffset: number;
  timeStartMs: number | null;
  timeEndMs: number | null;
  alignmentStatus: SegmentAlignmentStatus;
  confidence: number | null;
  evidence: string[];
  sourceAnchor: SourceAnchor;
  metadata?: SegmentMetadata;
  excludedFromExercises?: boolean;
}

export interface DocumentWarning {
  code: string;
  message: string;
  sourceAnchor: SourceAnchor | null;
}

/** Versioned, JSON-serializable parse result shared by every document format adapter. */
export interface ParsedDocument {
  schemaVersion: 1;
  id: string;
  format: TextDocumentFormat;
  filename: string | null;
  mimeType: string | null;
  sourceUrl: string | null;
  title: string | null;
  /** Exact input text when the source was supplied as text; binary sources remain with the caller. */
  originalText: string | null;
  text: string;
  chapters: ParsedChapter[];
  paragraphs: ParsedParagraph[];
  segments: ParsedTextSegment[];
  warnings: DocumentWarning[];
}

export interface TextParserPort {
  parse(input: TextParseInput): Promise<ParsedDocument>;
}

export interface ParsedAudioMetadata {
  durationMs: number | null;
  language?: string | null;
  mediaId?: string | null;
  originalOffsetMs?: number;
}

export interface TimedTranscriptInput {
  words: TimedWord[];
  transcriptText?: string | null;
  provider?: string | null;
}

export interface AlignedWord {
  text: string;
  sourceStartOffset: number;
  sourceEndOffset: number;
  timeStartMs: number | null;
  timeEndMs: number | null;
  status: 'aligned' | 'needs_review' | 'unmatched';
  confidence: number | null;
  evidence: string[];
}

export interface AlignedSegment {
  segmentId: string;
  sourceStartOffset: number;
  sourceEndOffset: number;
  timeStartMs: number | null;
  timeEndMs: number | null;
  status: SegmentAlignmentStatus;
  confidence: number | null;
  evidence: string[];
}

export interface UnmatchedAudioWord {
  text: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
  timedWordOrdinal: number;
}

export interface AudioTextAlignmentResult {
  inference?: import('@listening/contracts').InferenceDiagnostics;
  schemaVersion: 1;
  documentId: string;
  status: 'aligned' | 'needs_review' | 'unmatched';
  segments: AlignedSegment[];
  words: AlignedWord[];
  unmatchedText: Array<{
    text: string;
    startOffset: number;
    endOffset: number;
    segmentId: string | null;
  }>;
  unmatchedAudio: UnmatchedAudioWord[];
  matchedWordCount: number;
  sourceWordCount: number;
  timedWordCount: number;
  confidence: number | null;
  confidenceBasis: 'text_coverage' | 'provider' | 'none';
  method:
    'provided_timestamps' | 'timed_transcript_sequence' | 'acoustic_forced_alignment' | 'unlocated';
  provider: string | null;
  /** Exact verified local alignment artifact, absent for other engines. */
  modelSha256?: string;
  /** Cues that could not be safely attached to this revision's current segments. */
  expiredCues?: ExpiredAlignedCue[];
  /** Unmatched-text references that could not be safely attached to a current segment. */
  expiredUnmatchedText?: ExpiredUnmatchedText[];
  warnings: DocumentWarning[];
}

export interface ExpiredAlignedCue extends AlignedSegment {
  reason:
    | 'source_evidence_missing'
    | 'source_cue_missing'
    | 'invalid_time_range'
    | 'no_unique_match'
    | 'ambiguous_match';
  ordinal: number | null;
}

export interface ExpiredUnmatchedText {
  text: string;
  startOffset: number;
  endOffset: number;
  segmentId: string;
  reason: ExpiredAlignedCue['reason'];
}

export interface AudioTextAlignerInput {
  document: ParsedDocument;
  audio: ParsedAudioMetadata;
  timedTranscript?: TimedTranscriptInput | null;
}

export interface AudioTextAlignerPort {
  align(input: AudioTextAlignerInput): Promise<AudioTextAlignmentResult>;
}
