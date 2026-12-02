import { parseSync } from 'subtitle';
import type { Node as SubtitleNode } from 'subtitle';
import type { NewSegmentInput } from './types.js';
import type { ParsedTranscript, TranscriptIssue } from './types.js';

interface Cue {
  text: string;
  startMs: number;
  endMs: number;
  needsReview: boolean;
  ordinal: number;
}

function cleanCueText(value: string): string {
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u200b/g, '')
    .replace(/[\t ]+/g, ' ')
    .trim();
}

function trimRange(source: string, start: number, end: number): [number, number] {
  while (start < end && /\s/u.test(source[start] ?? '')) start += 1;
  while (end > start && /\s/u.test(source[end - 1] ?? '')) end -= 1;
  return [start, end];
}

function splitPlainText(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const separator = /\r?\n[\t ]*\r?\n+/g;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = separator.exec(text)) !== null) {
    const [rangeStart, rangeEnd] = trimRange(text, start, match.index);
    if (rangeEnd > rangeStart) ranges.push({ start: rangeStart, end: rangeEnd });
    start = match.index + match[0].length;
  }
  const [rangeStart, rangeEnd] = trimRange(text, start, text.length);
  if (rangeEnd > rangeStart) ranges.push({ start: rangeStart, end: rangeEnd });
  return ranges;
}

function createPlainSegments(text: string): NewSegmentInput[] {
  return splitPlainText(text).map(({ start, end }) => ({
    text: text.slice(start, end),
    textStartOffset: start,
    textEndOffset: end,
    timeStartMs: null,
    timeEndMs: null,
    alignmentStatus: 'unmatched',
    excludedFromExercises: false,
  }));
}

function cuesToTranscript(cues: Cue[], issues: TranscriptIssue[]): ParsedTranscript {
  const textParts: string[] = [];
  const segments: NewSegmentInput[] = [];
  let offset = 0;
  for (const cue of cues) {
    if (textParts.length > 0) {
      textParts.push('\n');
      offset += 1;
    }
    const start = offset;
    textParts.push(cue.text);
    offset += cue.text.length;
    segments.push({
      text: cue.text,
      textStartOffset: start,
      textEndOffset: offset,
      timeStartMs: cue.startMs >= 0 && cue.endMs > cue.startMs ? cue.startMs : null,
      timeEndMs: cue.startMs >= 0 && cue.endMs > cue.startMs ? cue.endMs : null,
      alignmentStatus: cue.needsReview ? 'needs_review' : 'aligned',
      excludedFromExercises: false,
    });
  }
  return { text: textParts.join(''), segments, issues };
}

function parseSubtitle(input: string, format: 'srt' | 'vtt'): ParsedTranscript {
  let normalized = input.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
  const issues: TranscriptIssue[] = [];
  const hasVttHeader = format !== 'vtt' || /^WEBVTT(?:\s|$)/u.test(normalized);
  if (!hasVttHeader) {
    issues.push({
      code: 'invalid_timestamp',
      message: 'WebVTT header is missing.',
      segmentOrdinal: null,
    });
  }
  if (format === 'vtt') {
    normalized = normalized
      .split(/\n[\t ]*\n+/u)
      .filter(
        (block, index) =>
          index === 0 || !/^(?:NOTE|STYLE|REGION)(?:\s|$)/iu.test(block.trimStart()),
      )
      .join('\n\n');
    normalized = normalized.replace(/^[^\n]+\n(?=(?:\d{2,}:)?\d{2}:\d{2}\.\d{3}\s*-->)/gmu, '');
  }

  let nodes: SubtitleNode[];
  try {
    nodes = parseSync(normalized);
  } catch {
    const fallback = normalized
      .split('\n')
      .filter(
        (line) =>
          !/^\s*\d+\s*$/u.test(line) &&
          !line.includes('-->') &&
          !/^\s*(?:WEBVTT|NOTE|STYLE|REGION)\b/iu.test(line),
      )
      .map((line) => cleanCueText(line))
      .filter(Boolean)
      .join('\n');
    const parsed = { text: fallback, segments: createPlainSegments(fallback), issues };
    parsed.issues.push({
      code: 'invalid_timestamp',
      message: `${format.toUpperCase()} could not be parsed; text is available without timing.`,
      segmentOrdinal: null,
    });
    for (const segment of parsed.segments) segment.alignmentStatus = 'needs_review';
    return parsed;
  }

  const cues: Cue[] = nodes
    .filter((node): node is Extract<SubtitleNode, { type: 'cue' }> => node.type === 'cue')
    .map((node, ordinal) => ({
      text: cleanCueText(node.data.text),
      startMs: node.data.start,
      endMs: node.data.end,
      needsReview:
        !hasVttHeader ||
        !Number.isFinite(node.data.start) ||
        !Number.isFinite(node.data.end) ||
        node.data.start < 0 ||
        node.data.end <= node.data.start,
      ordinal,
    }))
    .filter((cue) => {
      if (cue.text) return true;
      issues.push({
        code: 'missing_cue_text',
        message: 'Subtitle cue has no text.',
        segmentOrdinal: cue.ordinal,
      });
      return false;
    });

  for (let index = 0; index < cues.length; index += 1) {
    const current = cues[index];
    const previous = cues[index - 1];
    if (!current || !previous) continue;
    if (current.startMs < previous.startMs) {
      current.needsReview = true;
      issues.push({
        code: 'out_of_order',
        message: 'Subtitle cues are not in chronological order.',
        segmentOrdinal: current.ordinal,
      });
    }
    if (current.startMs < previous.endMs) {
      current.needsReview = true;
      previous.needsReview = true;
      issues.push({
        code: 'overlapping_cues',
        message: 'Subtitle cue overlaps the preceding cue.',
        segmentOrdinal: current.ordinal,
      });
    }
  }
  return cuesToTranscript(cues, issues);
}

export function parsePlainText(text: string): ParsedTranscript {
  return { text, segments: createPlainSegments(text), issues: [] };
}

export function parseSrt(input: string): ParsedTranscript {
  const normalized = input.replace(/^\uFEFF/u, '');
  if (/^WEBVTT(?:\s|$)/u.test(normalized)) {
    return {
      text: normalized,
      segments: createPlainSegments(normalized).map((segment) => ({
        ...segment,
        alignmentStatus: 'needs_review',
      })),
      issues: [
        {
          code: 'invalid_timestamp',
          message: 'WebVTT content was supplied as SRT.',
          segmentOrdinal: null,
        },
      ],
    };
  }
  return parseSubtitle(input, 'srt');
}

export function parseVtt(input: string): ParsedTranscript {
  return parseSubtitle(input, 'vtt');
}
