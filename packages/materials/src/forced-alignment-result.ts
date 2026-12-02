import type {
  AlignedSegment,
  AlignedWord,
  AudioTextAlignmentResult,
  DocumentWarning,
  ParsedDocument,
  ParsedAudioMetadata,
} from './types.js';

export interface SourceMapText {
  text: string;
  sourceOffsets: number[];
}

export interface EchoTimelineEntry {
  type: string;
  text?: string;
  startTime: number;
  endTime: number;
  startOffsetUtf16?: number;
  endOffsetUtf16?: number;
  confidence?: number;
}

export interface EchoResult {
  schemaVersion: 1;
  engine: 'echogarden-3.4.0-dtw';
  language?: string;
  transcript: string;
  timeline: EchoTimelineEntry[];
  wordTimeline: EchoTimelineEntry[];
}

interface EchoAudioMetadata extends ParsedAudioMetadata {
  durationMs: number;
  originalOffsetMs?: number;
}

interface WordToken {
  text: string;
  start: number;
  end: number;
}

interface MappedTime {
  startMs: number;
  endMs: number;
  confidence: number | null;
}

interface MappedTimePoint {
  startMs: number;
  endMs: number;
}

interface SourceRange {
  start: number;
  end: number;
}

interface EchoMappingContext {
  document: ParsedDocument;
  audio: EchoAudioMetadata;
  output: EchoResult;
  transformed: SourceMapText;
  originalOffsetMs: number;
  tokens: WordToken[];
  sourceWordTimeline: Map<string, EchoTimelineEntry>;
  wordSourceRanges: Map<EchoTimelineEntry, SourceRange>;
}

interface MappedWords {
  words: AlignedWord[];
  unmatchedText: AudioTextAlignmentResult['unmatchedText'];
  matchedWordCount: number;
}

const WORD_SEGMENTER = new Intl.Segmenter('en', { granularity: 'word' });

function mapSourceRange(start: number, end: number, sourceOffsets: number[]): SourceRange | null {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end <= start ||
    end > sourceOffsets.length
  ) {
    return null;
  }
  const sourceStart = sourceOffsets[start];
  const sourceLast = sourceOffsets[end - 1];
  if (sourceStart === undefined || sourceLast === undefined) return null;
  return { start: sourceStart, end: sourceLast + 1 };
}

function tokenize(text: string): WordToken[] {
  return [...WORD_SEGMENTER.segment(text)]
    .filter((part) => part.isWordLike)
    .map((part) => ({
      text: part.segment,
      start: part.index,
      end: part.index + part.segment.length,
    }));
}

function mappedTime(
  entry: EchoTimelineEntry,
  originalOffsetMs: number,
  durationMs: number,
): MappedTime | null {
  const range = mappedTimePoint(entry, originalOffsetMs, durationMs);
  if (!range || range.endMs <= range.startMs) return null;
  return {
    ...range,
    confidence:
      typeof entry.confidence === 'number' &&
      Number.isFinite(entry.confidence) &&
      entry.confidence >= 0 &&
      entry.confidence <= 1
        ? entry.confidence
        : null,
  };
}

function mappedTimePoint(
  entry: EchoTimelineEntry,
  originalOffsetMs: number,
  durationMs: number,
): MappedTimePoint | null {
  if (
    typeof entry.startTime !== 'number' ||
    typeof entry.endTime !== 'number' ||
    !Number.isFinite(entry.startTime) ||
    !Number.isFinite(entry.endTime) ||
    entry.startTime < 0 ||
    entry.endTime < entry.startTime
  ) {
    return null;
  }
  const startMs = Math.round(entry.startTime * 1000 + originalOffsetMs);
  const endMs = Math.round(entry.endTime * 1000 + originalOffsetMs);
  if (startMs < 0 || endMs < startMs || endMs > durationMs + 250) return null;
  return { startMs, endMs };
}

function sourceSegmentAt(document: ParsedDocument, offset: number): string | null {
  return (
    document.segments.find((segment) => offset >= segment.startOffset && offset < segment.endOffset)
      ?.id ?? null
  );
}

function overlapLength(
  firstStart: number,
  firstEnd: number,
  secondStart: number,
  secondEnd: number,
) {
  return Math.max(0, Math.min(firstEnd, secondEnd) - Math.max(firstStart, secondStart));
}

function addWarning(warnings: DocumentWarning[], code: string, message: string): void {
  warnings.push({ code, message, sourceAnchor: null });
}

function createMappingContext(
  document: ParsedDocument,
  audio: EchoAudioMetadata,
  transformed: SourceMapText,
  output: EchoResult,
): EchoMappingContext {
  const originalOffsetMs = audio.originalOffsetMs ?? 0;
  const tokens = tokenize(transformed.text);
  const sourceWordTimeline = new Map<string, EchoTimelineEntry>();
  const wordSourceRanges = new Map<EchoTimelineEntry, SourceRange>();
  for (const entry of output.wordTimeline) {
    const range = mapSourceRange(
      entry.startOffsetUtf16 as number,
      entry.endOffsetUtf16 as number,
      transformed.sourceOffsets,
    );
    if (range) wordSourceRanges.set(entry, range);
    sourceWordTimeline.set(`${entry.startOffsetUtf16}:${entry.endOffsetUtf16}`, entry);
  }
  return {
    document,
    audio,
    output,
    transformed,
    originalOffsetMs,
    tokens,
    sourceWordTimeline,
    wordSourceRanges,
  };
}

function mapWords(context: EchoMappingContext): MappedWords {
  const { document, audio, transformed, tokens, sourceWordTimeline, wordSourceRanges } = context;
  const words: AlignedWord[] = [];
  const unmatchedText: AudioTextAlignmentResult['unmatchedText'] = [];
  let matchedWordCount = 0;
  for (const token of tokens) {
    const key = `${token.start}:${token.end}`;
    const echoWord = sourceWordTimeline.get(key);
    const range = echoWord ? wordSourceRanges.get(echoWord) : null;
    const time = echoWord ? mappedTime(echoWord, context.originalOffsetMs, audio.durationMs) : null;
    const aligned = Boolean(echoWord && range && time);
    const sourceRange = range ?? mapSourceRange(token.start, token.end, transformed.sourceOffsets);
    const start = sourceRange?.start ?? token.start;
    const end = sourceRange?.end ?? token.end;
    const segmentId = sourceSegmentAt(document, start);
    words.push({
      text: document.text.slice(start, end),
      sourceStartOffset: start,
      sourceEndOffset: end,
      timeStartMs: aligned ? (time?.startMs ?? null) : null,
      timeEndMs: aligned ? (time?.endMs ?? null) : null,
      status: aligned ? 'needs_review' : 'unmatched',
      confidence: aligned ? (time?.confidence ?? null) : null,
      evidence: aligned
        ? ['echogarden_dtw_utf16_source_offset', 'automatic_alignment_requires_review']
        : echoWord
          ? ['echogarden_word_has_no_valid_positive_duration']
          : ['no_echogarden_word_for_source_range'],
    });
    if (aligned) {
      matchedWordCount += 1;
    } else {
      unmatchedText.push({
        text: document.text.slice(start, end),
        startOffset: start,
        endOffset: end,
        segmentId,
      });
    }
  }
  return { words, unmatchedText, matchedWordCount };
}

function mapUnmatchedAudio(
  context: EchoMappingContext,
): AudioTextAlignmentResult['unmatchedAudio'] {
  const { document, output, tokens, sourceWordTimeline, wordSourceRanges } = context;
  const matchedEchoWords = new Set<EchoTimelineEntry>();
  for (const token of tokens) {
    const entry = sourceWordTimeline.get(`${token.start}:${token.end}`);
    if (entry) matchedEchoWords.add(entry);
  }
  const unmatchedAudio: AudioTextAlignmentResult['unmatchedAudio'] = [];
  output.wordTimeline.forEach((entry, timedWordOrdinal) => {
    if (matchedEchoWords.has(entry)) return;
    const range = wordSourceRanges.get(entry);
    const time = mappedTime(entry, context.originalOffsetMs, context.audio.durationMs);
    unmatchedAudio.push({
      text: range ? document.text.slice(range.start, range.end) : (entry.text ?? ''),
      timeStartMs: time?.startMs ?? null,
      timeEndMs: time?.endMs ?? null,
      timedWordOrdinal,
    });
  });
  return unmatchedAudio;
}

function mapSegments(context: EchoMappingContext): AlignedSegment[] {
  const { document, output, wordSourceRanges, originalOffsetMs, audio } = context;
  return document.segments.map((segment) => {
    const segmentWordTimes = output.wordTimeline.flatMap((entry) => {
      const range = wordSourceRanges.get(entry);
      const time = mappedTimePoint(entry, originalOffsetMs, audio.durationMs);
      if (
        !range ||
        !time ||
        overlapLength(range.start, range.end, segment.startOffset, segment.endOffset) === 0
      ) {
        return [];
      }
      return [{ time, positiveDuration: time.endMs > time.startMs }];
    });
    const hasPositiveDurationEvidence = segmentWordTimes.some((entry) => entry.positiveDuration);
    const startMs = Math.min(...segmentWordTimes.map((entry) => entry.time.startMs));
    const endMs = Math.max(...segmentWordTimes.map((entry) => entry.time.endMs));
    if (hasPositiveDurationEvidence && startMs < endMs) {
      return {
        segmentId: segment.id,
        sourceStartOffset: segment.startOffset,
        sourceEndOffset: segment.endOffset,
        timeStartMs: startMs,
        timeEndMs: endMs,
        status: 'needs_review' as const,
        confidence: null,
        evidence: [
          'echogarden_dtw_word_timeline_source_bounds',
          'automatic_alignment_requires_review',
        ],
      };
    }
    return {
      segmentId: segment.id,
      sourceStartOffset: segment.startOffset,
      sourceEndOffset: segment.endOffset,
      timeStartMs: null,
      timeEndMs: null,
      status: 'unmatched' as const,
      confidence: null,
      evidence: [],
    };
  });
}

export function resultFromEcho(
  document: ParsedDocument,
  audio: EchoAudioMetadata,
  transformed: SourceMapText,
  output: EchoResult,
): AudioTextAlignmentResult {
  const context = createMappingContext(document, audio, transformed, output);
  const mappedWords = mapWords(context);
  const unmatchedAudio = mapUnmatchedAudio(context);
  const segments = mapSegments(context);
  const warnings = [...document.warnings];
  if (mappedWords.unmatchedText.length > 0) {
    addWarning(
      warnings,
      'acoustic_words_unmatched',
      `${mappedWords.unmatchedText.length} source words have no valid acoustic timestamp and need review.`,
    );
  }
  if (audio.originalOffsetMs) {
    addWarning(
      warnings,
      'alignment_times_offset',
      'Alignment times include the selected audio offset.',
    );
  }
  return {
    schemaVersion: 1,
    documentId: document.id,
    status: 'needs_review',
    segments,
    words: mappedWords.words,
    unmatchedText: mappedWords.unmatchedText,
    unmatchedAudio,
    matchedWordCount: mappedWords.matchedWordCount,
    sourceWordCount: context.tokens.length,
    timedWordCount: output.wordTimeline.filter((entry) =>
      mappedTime(entry, context.originalOffsetMs, audio.durationMs),
    ).length,
    confidence: null,
    confidenceBasis: 'none',
    method: 'acoustic_forced_alignment',
    provider: output.engine,
    warnings,
  };
}
