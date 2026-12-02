import type { SegmentMetadata } from '@listening/contracts';
import type {
  AlignedSegment,
  AlignedWord,
  AudioTextAlignmentResult,
  ExpiredAlignedCue,
  ExpiredUnmatchedText,
  DocumentWarning,
  ParsedChapter,
  ParsedDocument,
  ParsedParagraph,
  ParsedTextSegment,
  SegmentAlignmentStatus,
  SourceAnchor,
  UnmatchedAudioWord,
} from '@listening/materials';
import type { RecordDecodeContext } from '@listening/storage';
import {
  finiteNumber,
  nonemptyString,
  nonnegativeInteger,
  nullableNumber,
  nullableString,
  object,
  oneOf,
  rows,
  string,
  stringArray,
} from './common.js';

const textFormats = ['text', 'srt', 'vtt', 'html', 'pdf', 'epub'] as const;
const anchorKinds = [
  'document',
  'paragraph',
  'subtitle_cue',
  'html_element',
  'pdf_page',
  'epub_spine_item',
] as const;
const alignmentStatuses = ['aligned', 'manual', 'needs_review', 'unmatched'] as const;
const expiredAlignmentReasons = [
  'source_evidence_missing',
  'source_cue_missing',
  'invalid_time_range',
  'no_unique_match',
  'ambiguous_match',
] as const;

export function decodeParsedDocument(value: unknown, context: RecordDecodeContext): ParsedDocument {
  const source = object(value, context, 'document');
  if (source.schemaVersion !== 1)
    throw new Error(`${context.collection}/${context.id} document.schemaVersion 不支持`);
  return {
    ...source,
    schemaVersion: 1,
    id: nonemptyString(source.id, context, 'id'),
    format: oneOf(source.format, textFormats, context, 'format'),
    filename: nullableString(source.filename, context, 'filename'),
    mimeType: nullableString(source.mimeType, context, 'mimeType'),
    sourceUrl: nullableString(source.sourceUrl, context, 'sourceUrl'),
    title: nullableString(source.title, context, 'title'),
    originalText: nullableString(source.originalText, context, 'originalText'),
    text: string(source.text, context, 'text'),
    chapters: rows(source.chapters, context, 'chapters', decodeChapter),
    paragraphs: rows(source.paragraphs, context, 'paragraphs', decodeParagraph),
    segments: rows(source.segments, context, 'segments', decodeTextSegment),
    warnings: rows(source.warnings, context, 'warnings', decodeWarning),
  };
}

export function decodeAudioTextAlignment(
  value: unknown,
  context: RecordDecodeContext,
): AudioTextAlignmentResult {
  const source = object(value, context, 'alignment');
  if (source.schemaVersion !== 1)
    throw new Error(`${context.collection}/${context.id} alignment.schemaVersion 不支持`);
  const result: AudioTextAlignmentResult = {
    ...source,
    schemaVersion: 1,
    documentId: nonemptyString(source.documentId, context, 'documentId'),
    status: oneOf(
      source.status,
      ['aligned', 'needs_review', 'unmatched'] as const,
      context,
      'status',
    ),
    segments: rows(source.segments, context, 'segments', decodeAlignedSegment),
    words: rows(source.words, context, 'words', decodeAlignedWord),
    unmatchedText: rows(source.unmatchedText, context, 'unmatchedText', (entry, current, path) => {
      const item = object(entry, current, path);
      return {
        ...item,
        text: string(item.text, current, `${path}.text`),
        startOffset: nonnegativeInteger(item.startOffset, current, `${path}.startOffset`),
        endOffset: nonnegativeInteger(item.endOffset, current, `${path}.endOffset`),
        segmentId: nullableString(item.segmentId, current, `${path}.segmentId`),
      };
    }),
    unmatchedAudio: rows(
      source.unmatchedAudio,
      context,
      'unmatchedAudio',
      decodeUnmatchedAudioWord,
    ),
    matchedWordCount: nonnegativeInteger(source.matchedWordCount, context, 'matchedWordCount'),
    sourceWordCount: nonnegativeInteger(source.sourceWordCount, context, 'sourceWordCount'),
    timedWordCount: nonnegativeInteger(source.timedWordCount, context, 'timedWordCount'),
    confidence: nullableNumber(source.confidence, context, 'confidence'),
    confidenceBasis: oneOf(
      source.confidenceBasis,
      ['text_coverage', 'provider', 'none'] as const,
      context,
      'confidenceBasis',
    ),
    method: oneOf(
      source.method,
      [
        'provided_timestamps',
        'timed_transcript_sequence',
        'acoustic_forced_alignment',
        'unlocated',
      ] as const,
      context,
      'method',
    ),
    provider: nullableString(source.provider, context, 'provider'),
    ...(source.expiredCues === undefined
      ? {}
      : { expiredCues: rows(source.expiredCues, context, 'expiredCues', decodeExpiredCue) }),
    ...(source.expiredUnmatchedText === undefined
      ? {}
      : {
          expiredUnmatchedText: rows(
            source.expiredUnmatchedText,
            context,
            'expiredUnmatchedText',
            decodeExpiredUnmatchedText,
          ),
        }),
    warnings: rows(source.warnings, context, 'warnings', decodeWarning),
  };
  if (source.modelSha256 !== undefined)
    result.modelSha256 = nonemptyString(source.modelSha256, context, 'modelSha256');
  return result;
}

function decodeExpiredCue(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): ExpiredAlignedCue {
  const source = object(value, context, path);
  return {
    ...decodeAlignedSegment(source, context, path),
    reason: oneOf(source.reason, expiredAlignmentReasons, context, `${path}.reason`),
    ordinal: nullableInteger(source.ordinal, context, `${path}.ordinal`),
    timeStartMs: nullableNumber(source.timeStartMs, context, `${path}.timeStartMs`),
    timeEndMs: nullableNumber(source.timeEndMs, context, `${path}.timeEndMs`),
  };
}

function decodeExpiredUnmatchedText(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): ExpiredUnmatchedText {
  const source = object(value, context, path);
  return {
    text: string(source.text, context, `${path}.text`),
    startOffset: nonnegativeInteger(source.startOffset, context, `${path}.startOffset`),
    endOffset: nonnegativeInteger(source.endOffset, context, `${path}.endOffset`),
    segmentId: nonemptyString(source.segmentId, context, `${path}.segmentId`),
    reason: oneOf(source.reason, expiredAlignmentReasons, context, `${path}.reason`),
  };
}

function decodeChapter(value: unknown, context: RecordDecodeContext, path: string): ParsedChapter {
  const source = object(value, context, path);
  return {
    ...source,
    id: nonemptyString(source.id, context, `${path}.id`),
    title: nullableString(source.title, context, `${path}.title`),
    ordinal: nonnegativeInteger(source.ordinal, context, `${path}.ordinal`),
    startOffset: nonnegativeInteger(source.startOffset, context, `${path}.startOffset`),
    endOffset: nonnegativeInteger(source.endOffset, context, `${path}.endOffset`),
    sourceAnchor: decodeSourceAnchor(source.sourceAnchor, context, `${path}.sourceAnchor`),
  };
}

function decodeParagraph(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): ParsedParagraph {
  const source = object(value, context, path);
  return {
    ...source,
    id: nonemptyString(source.id, context, `${path}.id`),
    chapterId: nonemptyString(source.chapterId, context, `${path}.chapterId`),
    ordinal: nonnegativeInteger(source.ordinal, context, `${path}.ordinal`),
    startOffset: nonnegativeInteger(source.startOffset, context, `${path}.startOffset`),
    endOffset: nonnegativeInteger(source.endOffset, context, `${path}.endOffset`),
    sourceAnchor: decodeSourceAnchor(source.sourceAnchor, context, `${path}.sourceAnchor`),
  };
}

function decodeTextSegment(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): ParsedTextSegment {
  const source = object(value, context, path);
  const result: ParsedTextSegment = {
    ...source,
    id: nonemptyString(source.id, context, `${path}.id`),
    chapterId: nonemptyString(source.chapterId, context, `${path}.chapterId`),
    paragraphId: nonemptyString(source.paragraphId, context, `${path}.paragraphId`),
    ordinal: nonnegativeInteger(source.ordinal, context, `${path}.ordinal`),
    text: string(source.text, context, `${path}.text`),
    startOffset: nonnegativeInteger(source.startOffset, context, `${path}.startOffset`),
    endOffset: nonnegativeInteger(source.endOffset, context, `${path}.endOffset`),
    timeStartMs: nullableNumber(source.timeStartMs, context, `${path}.timeStartMs`),
    timeEndMs: nullableNumber(source.timeEndMs, context, `${path}.timeEndMs`),
    alignmentStatus: oneOf(
      source.alignmentStatus,
      alignmentStatuses,
      context,
      `${path}.alignmentStatus`,
    ),
    confidence: nullableNumber(source.confidence, context, `${path}.confidence`),
    evidence: stringArray(source.evidence, context, `${path}.evidence`),
    sourceAnchor: decodeSourceAnchor(source.sourceAnchor, context, `${path}.sourceAnchor`),
  };
  if (source.metadata !== undefined)
    result.metadata = decodeSegmentMetadata(source.metadata, context, `${path}.metadata`);
  if (source.excludedFromExercises !== undefined)
    result.excludedFromExercises = booleanValue(
      source.excludedFromExercises,
      context,
      `${path}.excludedFromExercises`,
    );
  return result;
}

function decodeSegmentMetadata(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): SegmentMetadata {
  const source = object(value, context, path);
  return {
    ...source,
    key: string(source.key, context, `${path}.key`),
    value: string(source.value, context, `${path}.value`),
    ruleId: nonemptyString(source.ruleId, context, `${path}.ruleId`),
    ruleVersion: nonnegativeInteger(source.ruleVersion, context, `${path}.ruleVersion`),
  };
}

function decodeSourceAnchor(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): SourceAnchor {
  const source = object(value, context, path);
  return {
    ...source,
    kind: oneOf(source.kind, anchorKinds, context, `${path}.kind`),
    ordinal: nullableInteger(source.ordinal, context, `${path}.ordinal`),
    sourceId: nullableString(source.sourceId, context, `${path}.sourceId`),
    pageNumber: nullableInteger(source.pageNumber, context, `${path}.pageNumber`),
    href: nullableString(source.href, context, `${path}.href`),
    startOffset: nullableInteger(source.startOffset, context, `${path}.startOffset`),
    endOffset: nullableInteger(source.endOffset, context, `${path}.endOffset`),
  };
}

function decodeWarning(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): DocumentWarning {
  const source = object(value, context, path);
  return {
    ...source,
    code: nonemptyString(source.code, context, `${path}.code`),
    message: string(source.message, context, `${path}.message`),
    sourceAnchor:
      source.sourceAnchor === null
        ? null
        : decodeSourceAnchor(source.sourceAnchor, context, `${path}.sourceAnchor`),
  };
}

function decodeAlignedSegment(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): AlignedSegment {
  const source = object(value, context, path);
  return {
    ...source,
    segmentId: nonemptyString(source.segmentId, context, `${path}.segmentId`),
    sourceStartOffset: nonnegativeInteger(
      source.sourceStartOffset,
      context,
      `${path}.sourceStartOffset`,
    ),
    sourceEndOffset: nonnegativeInteger(source.sourceEndOffset, context, `${path}.sourceEndOffset`),
    timeStartMs: nullableNumber(source.timeStartMs, context, `${path}.timeStartMs`),
    timeEndMs: nullableNumber(source.timeEndMs, context, `${path}.timeEndMs`),
    status: oneOf(source.status, alignmentStatuses, context, `${path}.status`),
    confidence: nullableNumber(source.confidence, context, `${path}.confidence`),
    evidence: stringArray(source.evidence, context, `${path}.evidence`),
  };
}

function decodeAlignedWord(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): AlignedWord {
  const source = object(value, context, path);
  return {
    ...source,
    text: string(source.text, context, `${path}.text`),
    sourceStartOffset: nonnegativeInteger(
      source.sourceStartOffset,
      context,
      `${path}.sourceStartOffset`,
    ),
    sourceEndOffset: nonnegativeInteger(source.sourceEndOffset, context, `${path}.sourceEndOffset`),
    timeStartMs: nullableNumber(source.timeStartMs, context, `${path}.timeStartMs`),
    timeEndMs: nullableNumber(source.timeEndMs, context, `${path}.timeEndMs`),
    status: oneOf(
      source.status,
      ['aligned', 'needs_review', 'unmatched'] as const,
      context,
      `${path}.status`,
    ),
    confidence: nullableNumber(source.confidence, context, `${path}.confidence`),
    evidence: stringArray(source.evidence, context, `${path}.evidence`),
  };
}

function decodeUnmatchedAudioWord(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): UnmatchedAudioWord {
  const source = object(value, context, path);
  return {
    ...source,
    text: string(source.text, context, `${path}.text`),
    timeStartMs: nullableNumber(source.timeStartMs, context, `${path}.timeStartMs`),
    timeEndMs: nullableNumber(source.timeEndMs, context, `${path}.timeEndMs`),
    timedWordOrdinal: nonnegativeInteger(
      source.timedWordOrdinal,
      context,
      `${path}.timedWordOrdinal`,
    ),
  };
}

function nullableInteger(
  value: unknown,
  context: RecordDecodeContext,
  path: string,
): number | null {
  return value === null ? null : nonnegativeInteger(value, context, path);
}

function booleanValue(value: unknown, context: RecordDecodeContext, path: string): boolean {
  if (typeof value === 'boolean') return value;
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path} 必须是布尔值`);
}
