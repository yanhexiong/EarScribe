import type { NewSegmentInput } from '@listening/contracts';
import type { ParsedTranscript, TranscriptIssue } from './types.js';

interface AssCue {
  text: string;
  startMs: number | null;
  endMs: number | null;
  ordinal: number;
}

const defaultFields = [
  'layer',
  'start',
  'end',
  'style',
  'name',
  'marginl',
  'marginr',
  'marginv',
  'effect',
  'text',
];

/** Parses SubStation Alpha / Advanced SubStation Alpha event dialogue rows. */
export function parseAss(input: string): ParsedTranscript {
  const normalized = input.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
  const issues: TranscriptIssue[] = [];
  const cues: AssCue[] = [];
  let inEvents = false;
  let fields = defaultFields;
  let ordinal = 0;

  for (const line of normalized.split('\n')) {
    const section = line.match(/^\s*\[([^\]]+)\]\s*$/u)?.[1];
    if (section) {
      inEvents = section.trim().toLowerCase() === 'events';
      continue;
    }
    if (!inEvents) continue;

    const format = line.match(/^\s*Format\s*:\s*(.+)$/iu)?.[1];
    if (format) {
      fields = format.split(',').map((field) => field.trim().toLowerCase());
      continue;
    }
    const dialogue = line.match(/^\s*Dialogue\s*:\s*(.*)$/iu)?.[1];
    if (dialogue === undefined) continue;

    const startIndex = fields.indexOf('start');
    const endIndex = fields.indexOf('end');
    const textIndex = fields.indexOf('text');
    const row = splitDialogueFields(dialogue, textIndex);
    const startMs = startIndex < 0 ? null : parseAssTime(row?.[startIndex] ?? '');
    const endMs = endIndex < 0 ? null : parseAssTime(row?.[endIndex] ?? '');
    const text = row?.[textIndex] === undefined ? '' : cleanAssText(row[textIndex]!);
    const cueOrdinal = ordinal++;
    if (!text) {
      issues.push({
        code: 'missing_cue_text',
        message: 'ASS subtitle cue has no text.',
        segmentOrdinal: cueOrdinal,
      });
      continue;
    }
    if (startMs === null || endMs === null || endMs <= startMs)
      issues.push({
        code: 'invalid_timestamp',
        message: 'ASS subtitle cue has invalid timing.',
        segmentOrdinal: cueOrdinal,
      });
    cues.push({ text, startMs, endMs, ordinal: cueOrdinal });
  }

  const issueOrdinals = new Set(
    issues.flatMap((item) => (item.segmentOrdinal === null ? [] : [item.segmentOrdinal])),
  );
  for (let index = 1; index < cues.length; index += 1) {
    const previous = cues[index - 1];
    const current = cues[index];
    if (!previous || !current || previous.startMs === null || current.startMs === null) continue;
    if (current.startMs < previous.startMs)
      issues.push({
        code: 'out_of_order',
        message: 'ASS subtitle cues are not in chronological order.',
        segmentOrdinal: current.ordinal,
      });
    if (previous.endMs !== null && current.startMs < previous.endMs)
      issues.push({
        code: 'overlapping_cues',
        message: 'ASS subtitle cue overlaps the preceding cue.',
        segmentOrdinal: current.ordinal,
      });
  }

  const textParts: string[] = [];
  const segments: NewSegmentInput[] = [];
  let offset = 0;
  for (const cue of cues) {
    if (textParts.length) {
      textParts.push('\n');
      offset += 1;
    }
    const start = offset;
    textParts.push(cue.text);
    offset += cue.text.length;
    const hasTiming = cue.startMs !== null && cue.endMs !== null && cue.endMs > cue.startMs;
    const hasIssue = issueOrdinals.has(cue.ordinal);
    segments.push({
      text: cue.text,
      textStartOffset: start,
      textEndOffset: offset,
      timeStartMs: hasTiming ? cue.startMs : null,
      timeEndMs: hasTiming ? cue.endMs : null,
      alignmentStatus: !hasTiming || hasIssue ? 'needs_review' : 'aligned',
      excludedFromExercises: false,
    });
  }
  return { text: textParts.join(''), segments, issues };
}

function splitDialogueFields(dialogue: string, textIndex: number): string[] | null {
  if (textIndex < 0) return null;
  const values: string[] = [];
  let start = 0;
  for (let field = 0; field < textIndex; field += 1) {
    const comma = dialogue.indexOf(',', start);
    if (comma < 0) return null;
    values.push(dialogue.slice(start, comma));
    start = comma + 1;
  }
  values.push(dialogue.slice(start));
  return values;
}

function parseAssTime(value: string): number | null {
  const match = value.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})\.(\d{1,2})$/u);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = Number((match[4] ?? '').padEnd(2, '0'));
  if (minutes >= 60 || seconds >= 60) return null;
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + fraction * 10;
}

function cleanAssText(value: string): string {
  return value
    .replace(/\{[^}]*\}/gu, '')
    .replace(/\\[Nn]/gu, '\n')
    .replace(/\\h/giu, ' ')
    .replace(/\\([{},\\])/gu, '$1')
    .replace(/<[^>]*>/gu, '')
    .replace(/[\t ]+/gu, ' ')
    .trim();
}
