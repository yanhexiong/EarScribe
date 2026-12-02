import type { SegmentMetadata, TextCleanupRule, TextProcessingConfig } from '@listening/contracts';
import nlp from 'compromise';
import type {
  AlignedWord,
  AudioTextAlignmentResult,
  DocumentWarning,
  ParsedDocument,
  ParsedTextSegment,
} from './types.js';

const MAX_DOCUMENT_CHARACTERS = 5_000_000;
const MAX_RULES = 500;
const MAX_SEGMENTS = 50_000;
const MAX_CLAUSES_PER_TEXT = 50_000;
const MAX_METADATA_CHARACTERS = 16_384;
const WORD_SEGMENTER = new Intl.Segmenter('en', { granularity: 'word' });
const SPEAKER_HEADER =
  /^[\p{L}\p{M}][\p{L}\p{M}'’.-]*(?:[\t ]+[\p{L}\p{M}][\p{L}\p{M}'’.-]*){0,3}[\t ]*\/[\t ]*[\p{L}\p{M}][\p{L}\p{M}'’.-]*(?:[\t ]+[\p{L}\p{M}][\p{L}\p{M}'’.-]*){0,3}$/u;

export interface ProtectedTextRange {
  startOffset: number;
  endOffset: number;
}

export interface ProcessTextDocumentOptions {
  alignment?: Pick<AudioTextAlignmentResult, 'documentId' | 'words' | 'segments'> | null;
  /** Absolute UTF-16 offsets in ParsedDocument.text. */
  protectedRanges?: readonly ProtectedTextRange[];
  split?: boolean;
}

export interface TextSegmentationOptions {
  splitOnCommas?: boolean;
  maxSentenceWords?: number;
}

export interface ClauseRange {
  start: number;
  end: number;
}

interface TextMatch extends ClauseRange {
  nextOffset: number;
  value: string;
}

interface CleanupRange extends ClauseRange {
  metadata: SegmentMetadata;
}

function trimRange(text: string, start: number, end: number): ClauseRange {
  while (start < end && /\s/u.test(text[start] ?? '')) start += 1;
  while (end > start && /\s/u.test(text[end - 1] ?? '')) end -= 1;
  return { start, end };
}

function appendClause(output: ClauseRange[], text: string, start: number, end: number): void {
  const trimmed = trimRange(text, start, end);
  if (trimmed.end <= trimmed.start) return;
  if (output.length >= MAX_CLAUSES_PER_TEXT)
    throw new RangeError('Text exceeds the clause split limit.');
  output.push(trimmed);
}

function sentenceWordCount(text: string): number {
  return [...WORD_SEGMENTER.segment(text)].filter((token) => token.isWordLike).length;
}

function sentenceRanges(text: string): ClauseRange[] {
  const boundaryText = text.replace(
    /(?<!\n)(?:\r\n|\r|\n)(?![\t ]*(?:\r\n|\r|\n))/gu,
    (lineBreak) => ' '.repeat(lineBreak.length),
  );
  const detected = nlp(boundaryText).sentences().json({ offset: true }) as Array<{
    offset?: { start?: number; length?: number };
  }>;
  const ranges = detected.flatMap(({ offset }) =>
    offset &&
    Number.isSafeInteger(offset.start) &&
    Number.isSafeInteger(offset.length) &&
    offset.start! >= 0 &&
    offset.length! > 0 &&
    offset.start! + offset.length! <= text.length
      ? [{ start: offset.start!, end: offset.start! + offset.length! }]
      : [],
  );
  return ranges.length ? ranges : [{ start: 0, end: text.length }];
}

function commaBoundaries(sentence: string): number[] {
  const boundaries: number[] = [];
  for (const punctuation of sentence.matchAll(/[,，]/gu)) {
    const index = punctuation.index;
    if (/\p{N}/u.test(sentence[index - 1] ?? '') && /\p{N}/u.test(sentence[index + 1] ?? ''))
      continue;
    boundaries.push(index + 1);
  }
  return boundaries;
}

function splitLongSentenceAtCommas(sentence: string, maxWords: number): number[] {
  const commas = commaBoundaries(sentence);
  if (commas.length === 0) return [0, sentence.length];
  const boundaries = [0, ...commas, sentence.length];
  const wordEnds = [...WORD_SEGMENTER.segment(sentence)]
    .filter((token) => token.isWordLike)
    .map((token) => token.index + token.segment.length);
  let wordIndex = 0;
  const wordsBeforeBoundary = boundaries.map((boundary) => {
    while (wordIndex < wordEnds.length && wordEnds[wordIndex]! <= boundary) wordIndex += 1;
    return wordIndex;
  });
  const minClauseWords = Math.min(maxWords, Math.max(4, Math.floor(maxWords * 0.25)));
  const result = [0];
  let start = 0;
  let startWordCount = 0;
  while (wordEnds.length - startWordCount > maxWords) {
    let bestUnderThreshold = -1;
    let firstOverThreshold = -1;
    for (let index = start + 1; index < boundaries.length - 1; index += 1) {
      const count = wordsBeforeBoundary[index]! - startWordCount;
      if (count < minClauseWords) continue;
      if (count <= maxWords) bestUnderThreshold = index;
      else {
        firstOverThreshold = index;
        break;
      }
    }
    const next = bestUnderThreshold >= 0 ? bestUnderThreshold : firstOverThreshold;
    if (next < 0) break;
    result.push(boundaries[next]!);
    start = next;
    startWordCount = wordsBeforeBoundary[next]!;
  }
  result.push(sentence.length);
  if (result.length < 3) return [0, sentence.length];
  return result;
}

/** Split at sentence endings first, then group comma clauses only for long sentences. */
export function splitClauseRanges(
  text: string,
  options: TextSegmentationOptions = {},
): ClauseRange[] {
  if (!text) return [];
  if (text.length > MAX_DOCUMENT_CHARACTERS)
    throw new RangeError('Text exceeds the clause split limit.');

  const maxWords =
    Number.isSafeInteger(options.maxSentenceWords) && options.maxSentenceWords! > 0
      ? options.maxSentenceWords!
      : 25;
  const splitOnCommas = options.splitOnCommas ?? true;
  const output: ClauseRange[] = [];
  for (const sentence of sentenceRanges(text)) {
    const sentenceText = text.slice(sentence.start, sentence.end);
    const boundaries =
      splitOnCommas && sentenceWordCount(sentenceText) > maxWords
        ? splitLongSentenceAtCommas(sentenceText, maxWords)
        : [0, sentenceText.length];
    for (let index = 0; index < boundaries.length - 1; index += 1)
      appendClause(
        output,
        text,
        sentence.start + boundaries[index]!,
        sentence.start + boundaries[index + 1]!,
      );
  }
  return output;
}

function skipWhitespace(text: string, offset: number, limit = text.length): number {
  let cursor = offset;
  while (cursor < limit && /\s/u.test(text[cursor] ?? '')) cursor += 1;
  return cursor;
}

function nextLineEnd(text: string, offset: number, limit: number): number {
  const newline = text.indexOf('\n', offset);
  return newline < 0 || newline >= limit ? limit : newline;
}

function matchRuleAt(
  text: string,
  offset: number,
  rule: TextCleanupRule,
  limit: number,
): TextMatch | null {
  if (offset < 0 || offset >= limit) return null;
  const match = rule.match;
  if (!match) return null;

  if (match.type === 'prefix') {
    if (!match.text || !text.startsWith(match.text, offset)) return null;
    const end = offset + match.text.length;
    if (end > limit) return null;
    return { start: offset, end, nextOffset: end, value: text.slice(offset, end).trim() };
  }

  if (match.type === 'leading_lines') {
    const lineCount = match.lineCount;
    if (!Number.isInteger(lineCount) || lineCount! < 1 || lineCount! > 10) return null;
    let cursor = offset;
    let end = offset;
    let firstLineEnd = offset;
    for (let line = 0; line < lineCount!; line += 1) {
      if (cursor >= limit) return null;
      end = nextLineEnd(text, cursor, limit);
      if (line === 0) firstLineEnd = end;
      if (end === limit) {
        if (line !== lineCount! - 1) return null;
        cursor = end;
      } else cursor = end + 1;
    }
    if (match.text && !text.slice(offset, firstLineEnd).trimStart().startsWith(match.text))
      return null;
    const trimmed = trimRange(text, offset, end);
    if (trimmed.end - trimmed.start > MAX_METADATA_CHARACTERS) return null;
    return {
      ...trimmed,
      nextOffset: cursor,
      value: text.slice(trimmed.start, trimmed.end),
    };
  }

  if (match.type === 'speaker_header') {
    const end = nextLineEnd(text, offset, limit);
    const line = text.slice(offset, end).trim();
    if (!SPEAKER_HEADER.test(line)) return null;
    const trimmed = trimRange(text, offset, end);
    return {
      ...trimmed,
      nextOffset: end < limit ? end + 1 : end,
      value: text.slice(trimmed.start, trimmed.end),
    };
  }

  return null;
}

function isValidConfig(config: TextProcessingConfig): boolean {
  return (
    config?.schemaVersion === 1 &&
    Number.isSafeInteger(config.version) &&
    config.version > 0 &&
    typeof config.splitOnCommas === 'boolean' &&
    (config.maxSentenceWords === undefined ||
      (Number.isSafeInteger(config.maxSentenceWords) &&
        config.maxSentenceWords >= 1 &&
        config.maxSentenceWords <= 200)) &&
    Array.isArray(config.rules)
  );
}

function validRules(config: TextProcessingConfig): TextCleanupRule[] {
  const ids = new Set<string>();
  const result: TextCleanupRule[] = [];
  for (const rule of config.rules.slice(0, MAX_RULES)) {
    if (
      !rule?.enabled ||
      !rule.id ||
      rule.id.length > 80 ||
      !rule.metadataKey ||
      rule.metadataKey.length > 100 ||
      ids.has(rule.id)
    )
      continue;
    ids.add(rule.id);
    if (
      !rule.match ||
      !['prefix', 'leading_lines', 'speaker_header'].includes(rule.match.type) ||
      !['document_start', 'segment_start'].includes(rule.scope)
    )
      continue;
    result.push(rule);
  }
  return result;
}

function addWarning(warnings: DocumentWarning[], code: string, message: string): DocumentWarning[] {
  if (warnings.some((warning) => warning.code === code)) return warnings;
  return [...warnings, { code, message, sourceAnchor: null }];
}

function existingMetadataByRule(
  document: ParsedDocument,
  rules: readonly TextCleanupRule[],
): Map<string, ClauseRange[]> {
  const ruleIds = new Set(rules.map((rule) => rule.id));
  const result = new Map<string, ClauseRange[]>();
  for (const segment of document.segments) {
    const id = segment.metadata?.ruleId;
    if (!id || !ruleIds.has(id)) continue;
    const ranges = result.get(id) ?? [];
    ranges.push({ start: segment.startOffset, end: segment.endOffset });
    result.set(id, ranges);
  }
  return result;
}

function leadingMetadataOffset(document: ParsedDocument): number {
  let cursor = 0;
  const segments = [...document.segments].sort(
    (left, right) => left.startOffset - right.startOffset,
  );
  for (const segment of segments) {
    if (segment.startOffset > skipWhitespace(document.text, cursor)) break;
    if (!segment.metadata || !segment.excludedFromExercises || segment.endOffset <= cursor)
      continue;
    cursor = segment.endOffset;
  }
  return skipWhitespace(document.text, cursor);
}

function addCleanupRange(
  ranges: CleanupRange[],
  match: TextMatch,
  rule: TextCleanupRule,
  ruleVersion: number,
): void {
  if (match.end <= match.start || !match.value || match.value.length > MAX_METADATA_CHARACTERS)
    return;
  if (ranges.some((range) => match.start < range.end && match.end > range.start)) return;
  ranges.push({
    start: match.start,
    end: match.end,
    metadata: { key: rule.metadataKey, value: match.value, ruleId: rule.id, ruleVersion },
  });
}

function findCleanupRanges(
  document: ParsedDocument,
  rules: readonly TextCleanupRule[],
  ruleVersion: number,
): CleanupRange[] {
  const ranges: CleanupRange[] = [];
  const byRule = existingMetadataByRule(document, rules);
  const documentRules = rules.filter((rule) => rule.scope === 'document_start');
  let documentCursor = leadingMetadataOffset(document);

  for (const rule of documentRules) {
    const existing = byRule.get(rule.id);
    if (existing?.length) {
      documentCursor = Math.max(documentCursor, ...existing.map((range) => range.end));
      documentCursor = skipWhitespace(document.text, documentCursor);
      continue;
    }
    const match = matchRuleAt(document.text, documentCursor, rule, document.text.length);
    if (!match) continue;
    addCleanupRange(ranges, match, rule, ruleVersion);
    documentCursor = skipWhitespace(document.text, match.nextOffset);
  }

  const segmentRules = rules.filter((rule) => rule.scope === 'segment_start');
  const appliedRulesByParagraph = new Map<string, Set<string>>();
  for (const segment of document.segments) {
    const paragraphRules = appliedRulesByParagraph.get(segment.paragraphId) ?? new Set<string>();
    appliedRulesByParagraph.set(segment.paragraphId, paragraphRules);
    if (segment.metadata?.ruleId) paragraphRules.add(segment.metadata.ruleId);
  }

  const alreadyAppliedByParagraph = new Map<string, Map<string, ClauseRange[]>>();
  for (const segment of document.segments) {
    if (!segment.metadata?.ruleId) continue;
    const paragraph = alreadyAppliedByParagraph.get(segment.paragraphId) ?? new Map();
    const occurrences = paragraph.get(segment.metadata.ruleId) ?? [];
    occurrences.push({ start: segment.startOffset, end: segment.endOffset });
    paragraph.set(segment.metadata.ruleId, occurrences);
    alreadyAppliedByParagraph.set(segment.paragraphId, paragraph);
  }

  for (const segment of document.segments) {
    if (segment.metadata || segment.excludedFromExercises) continue;
    let cursor = segment.startOffset;
    for (const range of ranges) {
      if (range.start <= cursor && range.end > cursor) cursor = range.end;
    }
    cursor = skipWhitespace(document.text, cursor, segment.endOffset);
    const applied = appliedRulesByParagraph.get(segment.paragraphId) ?? new Set<string>();
    const existingParagraphRules = alreadyAppliedByParagraph.get(segment.paragraphId);

    for (const rule of segmentRules) {
      const existing = existingParagraphRules?.get(rule.id);
      if (existing?.length) {
        cursor = Math.max(cursor, ...existing.map((range) => range.end));
        cursor = skipWhitespace(document.text, cursor, segment.endOffset);
        continue;
      }
      if (applied.has(rule.id)) continue;
      const match = matchRuleAt(document.text, cursor, rule, segment.endOffset);
      if (!match) continue;
      const before = ranges.length;
      addCleanupRange(ranges, match, rule, ruleVersion);
      if (ranges.length === before) continue;
      applied.add(rule.id);
      cursor = skipWhitespace(document.text, match.nextOffset, segment.endOffset);
    }
  }

  return ranges.sort((left, right) => left.start - right.start || left.end - right.end);
}

function validProtectedRanges(
  input: readonly ProtectedTextRange[] | undefined,
  textLength: number,
): ProtectedTextRange[] {
  return (input ?? [])
    .filter(
      ({ startOffset, endOffset }) =>
        Number.isSafeInteger(startOffset) &&
        Number.isSafeInteger(endOffset) &&
        startOffset >= 0 &&
        endOffset <= textLength &&
        endOffset > startOffset,
    )
    .slice(0, MAX_SEGMENTS)
    .sort((left, right) => left.startOffset - right.startOffset);
}

function splitWithProtection(
  text: string,
  absoluteStart: number,
  protectedRanges: readonly ProtectedTextRange[],
  options: TextSegmentationOptions,
): { ranges: ClauseRange[]; protectedBoundarySkipped: boolean } {
  const clauses = splitClauseRanges(text, options);
  if (clauses.length < 2 || protectedRanges.length === 0)
    return { ranges: clauses, protectedBoundarySkipped: false };

  const ranges: ClauseRange[] = [];
  let start = clauses[0]!.start;
  let protectedBoundarySkipped = false;
  for (let index = 0; index < clauses.length; index += 1) {
    const clause = clauses[index]!;
    const next = clauses[index + 1];
    if (
      next &&
      protectedRanges.some(
        (range) =>
          range.startOffset < absoluteStart + clause.end &&
          absoluteStart + clause.end < range.endOffset,
      )
    ) {
      protectedBoundarySkipped = true;
      continue;
    }
    const trimmed = trimRange(text, start, clause.end);
    if (trimmed.end > trimmed.start) ranges.push(trimmed);
    if (next) start = next.start;
  }
  return { ranges, protectedBoundarySkipped };
}

function normalizeWord(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[’]/gu, "'")
    .replace(/[^\p{L}\p{M}\p{N}'-]/gu, '');
}

function sameMetadata(
  left: SegmentMetadata | undefined,
  right: SegmentMetadata | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.key === right.key &&
      left.value === right.value &&
      left.ruleId === right.ruleId &&
      left.ruleVersion === right.ruleVersion)
  );
}

function validSourceRange(document: ParsedDocument, source: ParsedTextSegment): boolean {
  return (
    source.startOffset >= 0 &&
    source.endOffset > source.startOffset &&
    source.endOffset <= document.text.length &&
    source.text === document.text.slice(source.startOffset, source.endOffset)
  );
}

function isSpeakerTransition(text: string): boolean {
  const firstLine = text.split(/\r?\n/u, 1)[0]?.trim() ?? '';
  if (SPEAKER_HEADER.test(firstLine)) return true;
  const label = /^([\p{Lu}][\p{L}\p{M}'’.-]*(?:[\t ]+[\p{Lu}][\p{L}\p{M}'’.-]*){0,2}):[\t ]+/u.exec(
    firstLine,
  )?.[1];
  if (!label) return false;
  return !new Set(['And', 'But', 'However', 'Meanwhile', 'Now', 'So', 'Then', 'Well']).has(label);
}

function endsAtSentenceBoundary(
  previous: ParsedTextSegment,
  gap: string,
  next: ParsedTextSegment,
): boolean {
  const trimmed = previous.text.trimEnd();
  const sentenceEnd = trimmed.length;
  if (!/[.!?。！？]["'’”»)]*$/u.test(trimmed)) return false;
  return sentenceRanges(previous.text + gap + next.text).some((range) => range.end <= sentenceEnd);
}

function canMergeSourceSegments(
  document: ParsedDocument,
  previous: ParsedTextSegment,
  next: ParsedTextSegment,
): boolean {
  if (
    !validSourceRange(document, previous) ||
    !validSourceRange(document, next) ||
    previous.metadata ||
    next.metadata ||
    previous.excludedFromExercises ||
    next.excludedFromExercises ||
    previous.paragraphId !== next.paragraphId ||
    previous.chapterId !== next.chapterId ||
    next.startOffset < previous.endOffset ||
    isSpeakerTransition(next.text)
  )
    return false;
  const gap = document.text.slice(previous.endOffset, next.startOffset);
  return (
    /^\s*$/u.test(gap) &&
    !/(?:\r?\n)[\t ]*(?:\r?\n)/u.test(gap) &&
    !endsAtSentenceBoundary(previous, gap, next)
  );
}

function mergedSource(
  document: ParsedDocument,
  group: readonly ParsedTextSegment[],
): ParsedTextSegment {
  const first = group[0]!;
  if (group.length === 1) return first;
  const last = group.at(-1)!;
  const startTime = first.timeStartMs;
  const endTime = last.timeEndMs;
  const trustedStatuses = ['aligned', 'manual'];
  const trustedBounds =
    startTime !== null &&
    endTime !== null &&
    Number.isFinite(startTime) &&
    Number.isFinite(endTime) &&
    startTime >= 0 &&
    endTime > startTime &&
    trustedStatuses.includes(first.alignmentStatus) &&
    trustedStatuses.includes(last.alignmentStatus);
  const alignmentStatus = trustedBounds
    ? first.alignmentStatus === last.alignmentStatus
      ? first.alignmentStatus
      : 'needs_review'
    : 'unmatched';
  const confidences = [first.confidence, last.confidence].filter(
    (confidence): confidence is number =>
      confidence !== null && confidence !== undefined && Number.isFinite(confidence),
  );
  return {
    ...first,
    id: `${first.id}:merged:${last.id}`,
    text: document.text.slice(first.startOffset, last.endOffset),
    endOffset: last.endOffset,
    timeStartMs: trustedBounds ? startTime : null,
    timeEndMs: trustedBounds ? endTime : null,
    alignmentStatus,
    confidence: confidences.length
      ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
      : null,
    evidence: [...new Set(group.flatMap((source) => source.evidence))],
  };
}

function mergeAdjacentSourceSegments(document: ParsedDocument): ParsedTextSegment[] {
  const groups: ParsedTextSegment[][] = [];
  for (const source of document.segments) {
    const current = groups.at(-1);
    const previous = current?.at(-1);
    if (current && previous && canMergeSourceSegments(document, previous, source))
      current.push(source);
    else groups.push([source]);
  }
  return groups.map((group) => mergedSource(document, group));
}

function timedBounds(
  text: string,
  startOffset: number,
  endOffset: number,
  words: readonly AlignedWord[],
): Pick<
  ParsedTextSegment,
  'timeStartMs' | 'timeEndMs' | 'alignmentStatus' | 'confidence' | 'evidence'
> {
  const localText = text.slice(startOffset, endOffset);
  const tokens = [...WORD_SEGMENTER.segment(localText)].filter((token) => token.isWordLike);
  if (tokens.length === 0)
    return {
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'unmatched',
      confidence: null,
      evidence: [],
    };

  const findWord = (token: (typeof tokens)[number]): AlignedWord | undefined => {
    const tokenStart = startOffset + token.index;
    const tokenEnd = tokenStart + token.segment.length;
    return words.find(
      (word) =>
        word.sourceStartOffset <= tokenStart &&
        word.sourceEndOffset >= tokenEnd &&
        word.status !== 'unmatched' &&
        Number.isFinite(word.timeStartMs) &&
        Number.isFinite(word.timeEndMs) &&
        word.timeStartMs !== null &&
        word.timeEndMs !== null &&
        word.timeStartMs >= 0 &&
        word.timeEndMs > word.timeStartMs &&
        normalizeWord(word.text) === normalizeWord(token.segment),
    );
  };
  const first = findWord(tokens[0]!);
  const last = findWord(tokens.at(-1)!);
  const timeStartMs = first?.timeStartMs ?? null;
  const timeEndMs = last?.timeEndMs ?? null;
  const hasBoundaries = timeStartMs !== null && timeEndMs !== null && timeEndMs > timeStartMs;
  const statuses = [first?.status, last?.status];
  const alignmentStatus =
    !first || !last
      ? 'needs_review'
      : statuses.every((status) => status === 'aligned')
        ? 'aligned'
        : 'needs_review';
  const confidences = [first?.confidence, last?.confidence].filter(
    (confidence): confidence is number =>
      confidence !== null && confidence !== undefined && Number.isFinite(confidence),
  );
  return {
    timeStartMs: hasBoundaries ? timeStartMs : null,
    timeEndMs: hasBoundaries ? timeEndMs : null,
    alignmentStatus: hasBoundaries ? alignmentStatus : 'needs_review',
    confidence: confidences.length
      ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
      : null,
    evidence: [...new Set([...(first?.evidence ?? []), ...(last?.evidence ?? [])])],
  };
}

function makeSegment(
  document: ParsedDocument,
  source: ParsedTextSegment,
  startOffset: number,
  endOffset: number,
  metadata: SegmentMetadata | undefined,
  originalRange: boolean,
  splitRange: boolean,
  alignment: Pick<AudioTextAlignmentResult, 'documentId' | 'words' | 'segments'> | null | undefined,
): ParsedTextSegment {
  const isOriginalRange =
    originalRange && startOffset === source.startOffset && endOffset === source.endOffset;
  const matchingAlignment = alignment?.documentId === document.id ? alignment : null;
  const alignedWords = matchingAlignment?.words ?? [];
  const alignedSegment = matchingAlignment?.segments.find(
    (segment) =>
      segment.sourceStartOffset === source.startOffset &&
      segment.sourceEndOffset === source.endOffset &&
      segment.status !== 'unmatched' &&
      segment.timeStartMs !== null &&
      segment.timeEndMs !== null &&
      Number.isFinite(segment.timeStartMs) &&
      Number.isFinite(segment.timeEndMs) &&
      segment.timeStartMs >= 0 &&
      segment.timeEndMs > segment.timeStartMs,
  );
  const wordTime = alignedWords.length
    ? timedBounds(document.text, startOffset, endOffset, alignedWords)
    : null;
  const hasWordTime =
    wordTime != null &&
    wordTime.timeStartMs !== null &&
    wordTime.timeEndMs !== null &&
    wordTime.timeEndMs > wordTime.timeStartMs;
  const preserveSourceTime =
    !splitRange && source.timeStartMs !== null && source.timeEndMs !== null;
  const segmentTime = !splitRange ? alignedSegment : undefined;
  const time = hasWordTime
    ? wordTime!
    : segmentTime
      ? {
          timeStartMs: segmentTime.timeStartMs,
          timeEndMs: segmentTime.timeEndMs,
          alignmentStatus: segmentTime.status,
          confidence: segmentTime.confidence,
          evidence: segmentTime.evidence,
        }
      : preserveSourceTime || isOriginalRange
        ? {
            timeStartMs: source.timeStartMs,
            timeEndMs: source.timeEndMs,
            alignmentStatus: source.alignmentStatus,
            confidence: source.confidence,
            evidence: source.evidence,
          }
        : {
            timeStartMs: null,
            timeEndMs: null,
            alignmentStatus:
              source.timeStartMs !== null || source.timeEndMs !== null || splitRange
                ? ('needs_review' as const)
                : ('unmatched' as const),
            confidence: null,
            evidence: [],
          };
  const unchanged = isOriginalRange && sameMetadata(metadata, source.metadata) && !splitRange;
  return {
    ...source,
    id: unchanged ? source.id : `${source.id}:range:${startOffset}-${endOffset}`,
    text: document.text.slice(startOffset, endOffset),
    startOffset,
    endOffset,
    timeStartMs: time.timeStartMs,
    timeEndMs: time.timeEndMs,
    alignmentStatus: time.alignmentStatus,
    confidence: time.confidence,
    evidence: time.evidence,
    ...(metadata
      ? { metadata, excludedFromExercises: true }
      : { excludedFromExercises: source.excludedFromExercises ?? false }),
  };
}

/** Apply declarative leading-text cleanup and optional clause segmentation without rewriting source text. */
export function processTextDocument(
  document: ParsedDocument,
  config: TextProcessingConfig,
  options: ProcessTextDocumentOptions = {},
): ParsedDocument {
  const rejected = rejectUnprocessableDocument(document, config);
  if (rejected) return rejected;

  let warnings = document.warnings;
  if (config.rules.length > MAX_RULES)
    warnings = addWarning(
      warnings,
      'text_processing_rule_limit_exceeded',
      '处理规则超过上限，已保留原解析结果。',
    );
  const rules = validRules(config);
  const ranges = findCleanupRanges(document, rules, config.version);
  const shouldSplit = options.split ?? true;
  const segmentation: TextSegmentationOptions = {
    splitOnCommas: config.splitOnCommas,
    maxSentenceWords: config.maxSentenceWords,
  };
  const protectedRanges = validProtectedRanges(options.protectedRanges, document.text.length);
  if ((options.protectedRanges?.length ?? 0) > protectedRanges.length)
    warnings = addWarning(
      warnings,
      'text_processing_protected_range_invalid',
      '部分挖空保护范围无效，已忽略。',
    );
  if (options.alignment && options.alignment.documentId !== document.id)
    warnings = addWarning(
      warnings,
      'text_processing_alignment_mismatch',
      '词级对齐结果不属于当前原文，分段时间未从该结果复制。',
    );

  const segments: ParsedTextSegment[] = [];
  let protectedBoundarySkipped = false;
  const sourceSegments = shouldSplit ? mergeAdjacentSourceSegments(document) : document.segments;
  for (const source of sourceSegments) {
    if (!validSourceRange(document, source)) {
      warnings = addWarning(
        warnings,
        'text_processing_segment_offset_invalid',
        '部分解析片段与原文偏移不一致，已原样保留。',
      );
      segments.push({ ...source, ordinal: segments.length });
      continue;
    }

    const overlapping = ranges
      .filter((range) => range.start < source.endOffset && range.end > source.startOffset)
      .sort((left, right) => left.start - right.start);
    const cuts = new Set<number>([source.startOffset, source.endOffset]);
    for (const range of overlapping) {
      cuts.add(Math.max(source.startOffset, range.start));
      cuts.add(Math.min(source.endOffset, range.end));
    }
    const points = [...cuts].sort((left, right) => left - right);
    for (let index = 0; index < points.length - 1; index += 1) {
      let start = points[index]!;
      let end = points[index + 1]!;
      if (end <= start) continue;
      const cleanup = overlapping.find((range) => range.start <= start && range.end >= end);
      if (!cleanup && overlapping.length) {
        const trimmed = trimRange(document.text, start, end);
        start = trimmed.start;
        end = trimmed.end;
      }
      if (end <= start) continue;
      const sourceMetadata = source.metadata;
      if (sourceMetadata || cleanup || !shouldSplit) {
        segments.push(
          makeSegment(
            document,
            source,
            start,
            end,
            cleanup?.metadata ?? sourceMetadata,
            !cleanup,
            false,
            options.alignment,
          ),
        );
        continue;
      }

      let splitRanges: ClauseRange[];
      try {
        const result = splitWithProtection(
          document.text.slice(start, end),
          start,
          protectedRanges,
          segmentation,
        );
        splitRanges = result.ranges;
        protectedBoundarySkipped ||= result.protectedBoundarySkipped;
      } catch {
        warnings = addWarning(
          warnings,
          'text_processing_clause_limit_exceeded',
          '句子切分数量超过上限，超限片段已保留原样。',
        );
        splitRanges = [{ start: 0, end: end - start }];
      }
      const splitRange = splitRanges.length > 1;
      for (const range of splitRanges) {
        segments.push(
          makeSegment(
            document,
            source,
            start + range.start,
            start + range.end,
            undefined,
            !splitRange && range.start === 0 && range.end === end - start,
            splitRange,
            options.alignment,
          ),
        );
      }
      if (segments.length > MAX_SEGMENTS)
        return {
          ...document,
          warnings: addWarning(
            warnings,
            'text_processing_segment_limit_exceeded',
            '处理后片段数量超过上限，已保留原解析结果。',
          ),
        };
    }
  }

  if (protectedBoundarySkipped)
    warnings = addWarning(
      warnings,
      'text_processing_protected_split_skipped',
      '部分逗号或句末切分与已有短语挖空相交，已保持该范围完整。',
    );
  return {
    ...document,
    segments: segments.map((segment, ordinal) => ({ ...segment, ordinal })),
    warnings,
  };
}

function rejectUnprocessableDocument(
  document: ParsedDocument,
  config: TextProcessingConfig,
): ParsedDocument | null {
  if (!isValidConfig(config))
    return {
      ...document,
      warnings: addWarning(
        document.warnings,
        'text_processing_config_invalid',
        '文字处理配置无效，已保留原解析结果。',
      ),
    };
  if (document.text.length > MAX_DOCUMENT_CHARACTERS || document.segments.length > MAX_SEGMENTS)
    return {
      ...document,
      warnings: addWarning(
        document.warnings,
        'text_processing_limit_exceeded',
        '材料超过文字处理上限，已保留原解析结果。',
      ),
    };

  return null;
}
