import { diffArrays } from 'diff';
import type { NewSegmentInput } from './types.js';
import type {
  AlignedSegment,
  AlignedWord,
  AlignmentResult,
  AudioTextAlignerInput,
  AudioTextAlignmentResult,
  ParsedDocument,
  TimedTranscriptInput,
  TimedWord,
  TranscriptIssue,
} from './types.js';

interface LexicalToken {
  text: string;
  normalized: string;
  start: number;
  end: number;
  timeStartMs?: number;
  timeEndMs?: number;
  sourceTimedOrdinal?: number;
  confidence?: number | null;
}

interface SequenceDiff {
  sourceToTimed: Map<number, number>;
  unmatchedSource: Set<number>;
  unmatchedTimed: Set<number>;
  sourceTokens: LexicalToken[];
  timedTokens: LexicalToken[];
}

const WORD_SEGMENTER = new Intl.Segmenter('en', { granularity: 'word' });
const SENTENCE_SEGMENTER = new Intl.Segmenter('en', { granularity: 'sentence' });
const MAX_ALIGNMENT_WORDS = 12_000;

function normalizeToken(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[’]/g, "'");
}

function tokenize(text: string): LexicalToken[] {
  const output: LexicalToken[] = [];
  for (const item of WORD_SEGMENTER.segment(text)) {
    if (!item.isWordLike) continue;
    const start = item.index;
    output.push({
      text: item.segment,
      normalized: normalizeToken(item.segment),
      start,
      end: start + item.segment.length,
    });
  }
  return output;
}

function timedTokens(
  words: TimedWord[],
  offsetMs: number,
): { tokens: LexicalToken[]; invalidCount: number } {
  const tokens: LexicalToken[] = [];
  let invalidCount = 0;
  words.forEach((word, sourceTimedOrdinal) => {
    if (
      !Number.isFinite(word.startMs) ||
      !Number.isFinite(word.endMs) ||
      word.startMs < 0 ||
      word.endMs <= word.startMs
    ) {
      invalidCount += 1;
      return;
    }
    const subTokens = tokenize(word.word);
    if (subTokens.length === 0) {
      invalidCount += 1;
      return;
    }
    for (const token of subTokens) {
      tokens.push({
        ...token,
        timeStartMs: word.startMs + offsetMs,
        timeEndMs: word.endMs + offsetMs,
        sourceTimedOrdinal,
        confidence: word.confidence ?? null,
      });
    }
  });
  return { tokens, invalidCount };
}

function compareSequences(sourceTokens: LexicalToken[], audioTokens: LexicalToken[]): SequenceDiff {
  const changes = diffArrays(sourceTokens, audioTokens, {
    comparator: (first, second) => first.normalized === second.normalized,
  });
  const sourceToTimed = new Map<number, number>();
  const unmatchedSource = new Set<number>();
  const unmatchedTimed = new Set<number>();
  let sourceIndex = 0;
  let timedIndex = 0;
  for (const change of changes) {
    const count = change.count;
    if (change.added) {
      for (let index = 0; index < count; index += 1) unmatchedTimed.add(timedIndex++);
    } else if (change.removed) {
      for (let index = 0; index < count; index += 1) unmatchedSource.add(sourceIndex++);
    } else {
      for (let index = 0; index < count; index += 1) {
        sourceToTimed.set(sourceIndex++, timedIndex++);
      }
    }
  }
  return { sourceToTimed, unmatchedSource, unmatchedTimed, sourceTokens, timedTokens: audioTokens };
}

function ambiguousRepeatedSourceTokens(
  text: string,
  sourceTokens: LexicalToken[],
  diff: SequenceDiff,
  document: ParsedDocument,
  unmatchedTimedSegments: Map<number, string | null>,
): Set<number> {
  const occurrences = new Map<string, number[][]>();
  for (const sentence of SENTENCE_SEGMENTER.segment(text)) {
    const start = sentence.index;
    const end = start + sentence.segment.length;
    const indices: number[] = [];
    sourceTokens.forEach((token, index) => {
      if (token.start >= start && token.start < end) indices.push(index);
    });
    if (indices.length === 0) continue;
    const key = indices.map((index) => sourceTokens[index]?.normalized ?? '').join(' ');
    if (!key) continue;
    const group = occurrences.get(key) ?? [];
    group.push(indices);
    occurrences.set(key, group);
  }
  const ambiguous = new Set<number>();
  for (const group of occurrences.values()) {
    if (group.length < 2) continue;
    const hasIncompleteOccurrence = group.some((indices) =>
      indices.some((index) => !diff.sourceToTimed.has(index)),
    );
    const groupSegmentIds = new Set(
      group.flatMap((indices) =>
        indices
          .map((index) => segmentForSourceIndex(document, sourceTokens, index))
          .filter((id): id is string => id !== null),
      ),
    );
    const hasExtraAudio = [...unmatchedTimedSegments.values()].some(
      (segmentId) => segmentId !== null && groupSegmentIds.has(segmentId),
    );
    if (hasIncompleteOccurrence || hasExtraAudio) {
      for (const indices of group) for (const index of indices) ambiguous.add(index);
    }
  }
  return ambiguous;
}

function segmentForOffset(document: ParsedDocument, offset: number): string | null {
  const segment = document.segments.find(
    (candidate) => offset >= candidate.startOffset && offset < candidate.endOffset,
  );
  return segment?.id ?? document.segments[0]?.id ?? null;
}

function segmentForSourceIndex(
  document: ParsedDocument,
  sourceTokens: LexicalToken[],
  index: number,
): string | null {
  const token = sourceTokens[index];
  return token ? segmentForOffset(document, token.start) : null;
}

function validMediaTime(startMs: number, endMs: number, durationMs: number | null): boolean {
  return (
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    startMs >= 0 &&
    endMs > startMs &&
    (durationMs === null || endMs <= durationMs + 250)
  );
}

function addWordIssue(
  warnings: AudioTextAlignmentResult['warnings'],
  code: string,
  message: string,
): void {
  warnings.push({ code, message, sourceAnchor: null });
}

function mapUnmatchedTimedSegments(
  diff: SequenceDiff,
  document: ParsedDocument,
): Map<number, string | null> {
  const timedToSource = new Map(
    [...diff.sourceToTimed].map(([sourceIndex, timedIndex]) => [timedIndex, sourceIndex]),
  );
  const nextSource: Array<number | undefined> = Array.from({ length: diff.timedTokens.length });
  let following: number | undefined;
  for (let index = diff.timedTokens.length - 1; index >= 0; index -= 1) {
    const matched = timedToSource.get(index);
    if (matched !== undefined) following = matched;
    nextSource[index] = following;
  }
  const result = new Map<number, string | null>();
  let previous: number | undefined;
  for (let index = 0; index < diff.timedTokens.length; index += 1) {
    const matched = timedToSource.get(index);
    if (matched !== undefined) {
      previous = matched;
      continue;
    }
    const nearestSource = nextSource[index] ?? previous;
    result.set(
      index,
      nearestSource === undefined
        ? (document.segments[0]?.id ?? null)
        : segmentForSourceIndex(document, diff.sourceTokens, nearestSource),
    );
  }
  return result;
}

function withProvidedTimestamps(input: AudioTextAlignerInput): AudioTextAlignmentResult {
  const warnings = [...input.document.warnings];
  const segments: AlignedSegment[] = input.document.segments.map((segment) => {
    const start = segment.timeStartMs;
    const end = segment.timeEndMs;
    const valid =
      start !== null && end !== null && validMediaTime(start, end, input.audio.durationMs);
    const sourceAligned =
      segment.alignmentStatus === 'aligned' || segment.alignmentStatus === 'manual';
    const status =
      valid && sourceAligned ? segment.alignmentStatus : valid ? 'needs_review' : 'unmatched';
    if (start !== null && end !== null && !valid) {
      warnings.push({
        code: 'timestamp_outside_media',
        message: 'Provided segment timestamp does not fit the audio duration.',
        sourceAnchor: segment.sourceAnchor,
      });
    }
    return {
      segmentId: segment.id,
      sourceStartOffset: segment.startOffset,
      sourceEndOffset: segment.endOffset,
      timeStartMs: valid ? start : null,
      timeEndMs: valid ? end : null,
      status,
      confidence: null,
      evidence: valid ? ['provided_segment_timestamp'] : [],
    };
  });
  const eligible = segments.filter(
    (segment) => segment.sourceEndOffset > segment.sourceStartOffset,
  );
  const hasTimes = eligible.some((segment) => segment.timeStartMs !== null);
  const allValid =
    eligible.length > 0 &&
    eligible.every((segment) => segment.status === 'aligned' || segment.status === 'manual');
  return {
    schemaVersion: 1,
    documentId: input.document.id,
    status: allValid ? 'aligned' : hasTimes ? 'needs_review' : 'unmatched',
    segments,
    words: [],
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: 0,
    sourceWordCount: tokenize(input.document.text).length,
    timedWordCount: 0,
    confidence: null,
    confidenceBasis: 'none',
    method: hasTimes ? 'provided_timestamps' : 'unlocated',
    provider: null,
    warnings,
  };
}

interface TimedAlignmentContext {
  input: AudioTextAlignerInput;
  sourceTokens: LexicalToken[];
  audioTokens: LexicalToken[];
  diff: SequenceDiff;
  unmatchedTimedSegments: Map<number, string | null>;
  ambiguousRepeatedTokens: Set<number>;
}

interface UnmatchedAlignmentEvidence {
  audio: AudioTextAlignmentResult['unmatchedAudio'];
  text: AudioTextAlignmentResult['unmatchedText'];
  bySegment: Set<string>;
  extraBySegment: Set<string>;
}

function unmatchedTimedAlignment(
  input: AudioTextAlignerInput,
  timedTranscript: TimedTranscriptInput,
  warnings: AudioTextAlignmentResult['warnings'],
  sourceTokens: LexicalToken[],
  audioTokens: LexicalToken[],
): AudioTextAlignmentResult {
  addWordIssue(
    warnings,
    'alignment_size_limit',
    'Automatic sequence matching was skipped because the transcript exceeds the alignment limit.',
  );
  const segments = input.document.segments.map((segment) => ({
    segmentId: segment.id,
    sourceStartOffset: segment.startOffset,
    sourceEndOffset: segment.endOffset,
    timeStartMs: null,
    timeEndMs: null,
    status: 'needs_review' as const,
    confidence: null,
    evidence: [],
  }));
  return {
    schemaVersion: 1,
    documentId: input.document.id,
    status: 'needs_review',
    segments,
    words: sourceTokens.map((token) => ({
      text: token.text,
      sourceStartOffset: token.start,
      sourceEndOffset: token.end,
      timeStartMs: null,
      timeEndMs: null,
      status: 'unmatched',
      confidence: null,
      evidence: [],
    })),
    unmatchedText: sourceTokens.map((token) => ({
      text: token.text,
      startOffset: token.start,
      endOffset: token.end,
      segmentId: segmentForOffset(input.document, token.start),
    })),
    unmatchedAudio: audioTokens.map((token) => ({
      text: token.text,
      timeStartMs: token.timeStartMs ?? null,
      timeEndMs: token.timeEndMs ?? null,
      timedWordOrdinal: token.sourceTimedOrdinal ?? -1,
    })),
    matchedWordCount: 0,
    sourceWordCount: sourceTokens.length,
    timedWordCount: audioTokens.length,
    confidence: 0,
    confidenceBasis: 'text_coverage',
    method: 'timed_transcript_sequence',
    provider: timedTranscript.provider ?? null,
    warnings,
  };
}

function timedAlignmentContext(
  input: AudioTextAlignerInput,
  sourceTokens: LexicalToken[],
  audioTokens: LexicalToken[],
): TimedAlignmentContext {
  const diff = compareSequences(sourceTokens, audioTokens);
  const unmatchedTimedSegments = mapUnmatchedTimedSegments(diff, input.document);
  const ambiguousRepeatedTokens = ambiguousRepeatedSourceTokens(
    input.document.text,
    sourceTokens,
    diff,
    input.document,
    unmatchedTimedSegments,
  );
  return {
    input,
    sourceTokens,
    audioTokens,
    diff,
    unmatchedTimedSegments,
    ambiguousRepeatedTokens,
  };
}

function collectUnmatchedEvidence(context: TimedAlignmentContext): UnmatchedAlignmentEvidence {
  const { input, sourceTokens, audioTokens, diff, unmatchedTimedSegments } = context;
  const audio: AudioTextAlignmentResult['unmatchedAudio'] = [];
  const text: AudioTextAlignmentResult['unmatchedText'] = [];
  const bySegment = new Set<string>();
  const extraBySegment = new Set<string>();
  for (const sourceIndex of diff.unmatchedSource) {
    const token = sourceTokens[sourceIndex];
    if (!token) continue;
    const segmentId = segmentForOffset(input.document, token.start);
    if (segmentId) bySegment.add(segmentId);
    text.push({
      text: token.text,
      startOffset: token.start,
      endOffset: token.end,
      segmentId,
    });
  }
  for (const timedIndex of diff.unmatchedTimed) {
    const token = audioTokens[timedIndex];
    if (!token) continue;
    const segmentId = unmatchedTimedSegments.get(timedIndex) ?? null;
    if (segmentId) extraBySegment.add(segmentId);
    audio.push({
      text: token.text,
      timeStartMs: token.timeStartMs ?? null,
      timeEndMs: token.timeEndMs ?? null,
      timedWordOrdinal: token.sourceTimedOrdinal ?? -1,
    });
  }
  return { audio, text, bySegment, extraBySegment };
}

function alignedTimedWords(context: TimedAlignmentContext): AlignedWord[] {
  return context.sourceTokens.map((token, sourceIndex) => {
    const timedIndex = context.diff.sourceToTimed.get(sourceIndex);
    const matched = timedIndex === undefined ? undefined : context.audioTokens[timedIndex];
    const valid =
      matched?.timeStartMs !== undefined &&
      matched.timeEndMs !== undefined &&
      validMediaTime(matched.timeStartMs, matched.timeEndMs, context.input.audio.durationMs);
    const repeatedAmbiguity = context.ambiguousRepeatedTokens.has(sourceIndex);
    return {
      text: token.text,
      sourceStartOffset: token.start,
      sourceEndOffset: token.end,
      timeStartMs: valid && !repeatedAmbiguity ? (matched.timeStartMs ?? null) : null,
      timeEndMs: valid && !repeatedAmbiguity ? (matched.timeEndMs ?? null) : null,
      status: repeatedAmbiguity ? 'needs_review' : valid ? 'aligned' : 'unmatched',
      confidence: repeatedAmbiguity ? null : (matched?.confidence ?? null),
      evidence: repeatedAmbiguity
        ? ['repeated_source_text', 'occurrence_time_uncertain']
        : valid
          ? ['exact_normalized_token_match', 'timed_asr_word']
          : [],
    };
  });
}

function alignedTimedSegments(
  context: TimedAlignmentContext,
  unmatched: UnmatchedAlignmentEvidence,
): AlignedSegment[] {
  const { input, sourceTokens, audioTokens, diff, ambiguousRepeatedTokens } = context;
  return input.document.segments.map((segment) => {
    const indices: number[] = [];
    sourceTokens.forEach((token, index) => {
      if (token.start >= segment.startOffset && token.start < segment.endOffset)
        indices.push(index);
    });
    const segmentMatched = indices.map((index) => diff.sourceToTimed.get(index));
    const fullyMatched = indices.length > 0 && segmentMatched.every((index) => index !== undefined);
    const hasUnmatchedAudio = unmatched.extraBySegment.has(segment.id);
    const hasUnmatchedText = unmatched.bySegment.has(segment.id);
    const hasRepeatedAmbiguity = indices.some((index) => ambiguousRepeatedTokens.has(index));
    const timed = segmentMatched
      .filter((index): index is number => index !== undefined)
      .map((index) => audioTokens[index])
      .filter((word): word is LexicalToken => !!word);
    const startMs = timed[0]?.timeStartMs ?? null;
    const endMs = timed.at(-1)?.timeEndMs ?? null;
    const validRange =
      startMs !== null && endMs !== null && validMediaTime(startMs, endMs, input.audio.durationMs);
    const canAlign =
      fullyMatched &&
      !hasUnmatchedAudio &&
      !hasUnmatchedText &&
      !hasRepeatedAmbiguity &&
      validRange;
    const localCoverage =
      indices.length === 0
        ? 0
        : indices.filter(
            (index) => diff.sourceToTimed.has(index) && !ambiguousRepeatedTokens.has(index),
          ).length / indices.length;
    return {
      segmentId: segment.id,
      sourceStartOffset: segment.startOffset,
      sourceEndOffset: segment.endOffset,
      timeStartMs: canAlign ? startMs : null,
      timeEndMs: canAlign ? endMs : null,
      status: canAlign ? 'aligned' : 'needs_review',
      confidence: localCoverage,
      evidence: canAlign
        ? ['exact_sequence_match', 'timed_asr_word_boundaries']
        : hasRepeatedAmbiguity
          ? ['repeated_source_text', 'occurrence_time_uncertain']
          : ['partial_or_disputed_sequence_match'],
    };
  });
}

function alignWithTimedTranscript(
  input: AudioTextAlignerInput,
  timedTranscript: TimedTranscriptInput,
): AudioTextAlignmentResult {
  const warnings = [...input.document.warnings];
  const sourceTokens = tokenize(input.document.text);
  const offsetMs = input.audio.originalOffsetMs ?? 0;
  const { tokens: audioTokens, invalidCount } = timedTokens(timedTranscript.words, offsetMs);
  if (invalidCount > 0)
    addWordIssue(
      warnings,
      'invalid_timed_words',
      `${invalidCount} timed ASR word(s) were skipped because their time range was invalid.`,
    );
  if (sourceTokens.length > MAX_ALIGNMENT_WORDS || audioTokens.length > MAX_ALIGNMENT_WORDS)
    return unmatchedTimedAlignment(input, timedTranscript, warnings, sourceTokens, audioTokens);

  const context = timedAlignmentContext(input, sourceTokens, audioTokens);
  const { diff, ambiguousRepeatedTokens } = context;
  if (ambiguousRepeatedTokens.size > 0)
    addWordIssue(
      warnings,
      'repeated_text_ambiguity',
      'Repeated source text has an incomplete or excess ASR sequence, so occurrence-specific time ranges are uncertain.',
    );
  const unmatched = collectUnmatchedEvidence(context);
  const words = alignedTimedWords(context);
  const segments = alignedTimedSegments(context, unmatched);
  const matchedWordCount = diff.sourceToTimed.size;
  const ambiguousMatchedWordCount = [...ambiguousRepeatedTokens].filter((index) =>
    diff.sourceToTimed.has(index),
  ).length;
  const confidence =
    sourceTokens.length > 0
      ? (matchedWordCount - ambiguousMatchedWordCount) / sourceTokens.length
      : null;
  addWordIssue(
    warnings,
    'asr_sequence_alignment',
    'Audio time ranges come from timed ASR words aligned to the supplied text by sequence; this is not acoustic forced alignment.',
  );
  if (unmatched.text.length > 0 || unmatched.audio.length > 0)
    addWordIssue(
      warnings,
      'text_audio_difference',
      'Transcript and ASR word sequences differ; affected segments need review.',
    );
  const status =
    segments.length > 0 && segments.every((segment) => segment.status === 'aligned')
      ? 'aligned'
      : matchedWordCount > 0
        ? 'needs_review'
        : 'unmatched';
  return {
    schemaVersion: 1,
    documentId: input.document.id,
    status,
    segments,
    words,
    unmatchedText: unmatched.text,
    unmatchedAudio: unmatched.audio,
    matchedWordCount,
    sourceWordCount: sourceTokens.length,
    timedWordCount: audioTokens.length,
    confidence,
    confidenceBasis: 'text_coverage',
    method: 'timed_transcript_sequence',
    provider: timedTranscript.provider ?? null,
    warnings,
  };
}

export function alignAudioText(input: AudioTextAlignerInput): AudioTextAlignmentResult {
  return input.timedTranscript
    ? alignWithTimedTranscript(input, input.timedTranscript)
    : withProvidedTimestamps(input);
}

export function createDefaultAudioTextAligner(): import('./types.js').AudioTextAlignerPort {
  return { align: async (input) => alignAudioText(input) };
}

function sentenceDocument(text: string): ParsedDocument {
  const sentences = [...SENTENCE_SEGMENTER.segment(text)];
  const nonempty = sentences
    .map((sentence) => ({
      text: sentence.segment.trim(),
      start: sentence.index,
      end: sentence.index + sentence.segment.length,
    }))
    .filter((sentence) => sentence.text.length > 0);
  const documentId = 'legacy-text-alignment';
  const chapterId = `${documentId}:chapter:0`;
  let content = '';
  const paragraphs: ParsedDocument['paragraphs'] = [];
  const segments: ParsedDocument['segments'] = [];
  nonempty.forEach((sentence, ordinal) => {
    if (content.length > 0) content += '\n\n';
    const startOffset = content.length;
    content += sentence.text;
    const endOffset = content.length;
    const paragraphId = `${documentId}:paragraph:${ordinal}`;
    const sourceAnchor = {
      kind: 'paragraph' as const,
      ordinal,
      sourceId: null,
      pageNumber: null,
      href: null,
      startOffset: sentence.start,
      endOffset: sentence.end,
    };
    paragraphs.push({ id: paragraphId, chapterId, ordinal, startOffset, endOffset, sourceAnchor });
    segments.push({
      id: `${documentId}:segment:${ordinal}`,
      chapterId,
      paragraphId,
      ordinal,
      text: sentence.text,
      startOffset,
      endOffset,
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'unmatched',
      confidence: null,
      evidence: [],
      sourceAnchor,
    });
  });
  return {
    schemaVersion: 1,
    id: documentId,
    format: 'text',
    filename: null,
    mimeType: 'text/plain',
    sourceUrl: null,
    title: null,
    originalText: text,
    text: content,
    chapters:
      nonempty.length > 0
        ? [
            {
              id: chapterId,
              title: null,
              ordinal: 0,
              startOffset: 0,
              endOffset: content.length,
              sourceAnchor: segments[0]?.sourceAnchor ?? {
                kind: 'document',
                ordinal: null,
                sourceId: null,
                pageNumber: null,
                href: null,
                startOffset: 0,
                endOffset: text.length,
              },
            },
          ]
        : [],
    paragraphs,
    segments,
    warnings: [],
  };
}

export function matchTimedTranscription(text: string, words: TimedWord[]): AlignmentResult {
  const document = sentenceDocument(text);
  const result = alignAudioText({
    document,
    audio: { durationMs: null },
    timedTranscript: { words },
  });
  const segments: NewSegmentInput[] = result.segments.map((segment) => ({
    text: document.text.slice(segment.sourceStartOffset, segment.sourceEndOffset),
    textStartOffset: segment.sourceStartOffset,
    textEndOffset: segment.sourceEndOffset,
    timeStartMs: segment.timeStartMs,
    timeEndMs: segment.timeEndMs,
    alignmentStatus: segment.status === 'aligned' ? 'aligned' : 'needs_review',
    excludedFromExercises: false,
  }));
  const issues: TranscriptIssue[] = result.warnings.map((warning) => ({
    code: warning.code === 'alignment_size_limit' ? 'alignment_too_large' : 'alignment_mismatch',
    message: warning.message,
    segmentOrdinal: null,
  }));
  return {
    text: document.text,
    segments,
    issues,
    matchedWordCount: result.matchedWordCount,
    sourceWordCount: result.sourceWordCount,
    timedWordCount: result.timedWordCount,
    unmatchedSourceTokens: result.unmatchedText.map((item) => item.text),
    unmatchedTranscriptTokens: result.unmatchedAudio.map((item) => item.text),
    needsReview: result.status !== 'aligned',
  };
}
