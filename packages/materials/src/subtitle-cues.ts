import { isSubtitleTranslationLine } from './chinese-subtitle-review.js';
import { distance } from 'fastest-levenshtein';
import { splitClauseRanges } from './text-processing.js';
import type { SubtitleOcrPreviewFrame, MaterialProcessingOptions } from '@listening/contracts';
export interface SubtitleCue {
  text: string;
  translation: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
}
const normalized = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export function mergeSubtitleFrames(
  frames: SubtitleOcrPreviewFrame[],
  stepMs: number,
  endMs: number,
): SubtitleCue[] {
  const result: SubtitleCue[] = [];
  let current: SubtitleCue | undefined;
  for (const f of frames) {
    const kept = f.lines.filter((l) => l.kept),
      text = kept.map((l) => l.text).join(' '),
      translation = f.lines
        .filter(isSubtitleTranslationLine)
        .map((l) => l.text)
        .join('');
    if (!text) {
      current = undefined;
      continue;
    }
    const scores = kept.map((l) => l.confidence).filter((n): n is number => n !== null),
      confidence = scores.length ? Math.min(...scores) : null;
    const a = normalized(current?.text ?? ''),
      b = normalized(text);
    const same =
      current &&
      f.atMs <= current.endMs + 1 &&
      (a === b || (Math.min(a.length, b.length) >= 12 && distance(a, b) <= 1));
    if (same) {
      current!.endMs = Math.min(endMs, f.atMs + stepMs);
      if (
        (confidence ?? 0) > (current!.confidence ?? 0) ||
        (a === b && /[.!?]["'”’]*$/u.test(text))
      ) {
        current!.text = text;
        current!.confidence = confidence;
      }
      if (!current!.translation) current!.translation = translation;
    } else {
      current = {
        text,
        translation,
        startMs: f.atMs,
        endMs: Math.min(endMs, f.atMs + stepMs),
        confidence,
      };
      result.push(current);
    }
  }
  return result;
}
export function segmentSubtitleCues(
  cues: SubtitleCue[],
  mode: 'sentence' | 'cue',
  options: MaterialProcessingOptions,
): SubtitleCue[] {
  if (mode === 'cue') return cues;
  const groups: SubtitleCue[][] = [];
  let group: SubtitleCue[] = [];
  for (const cue of cues) {
    group.push(cue);
    if (/[.!?]["'”’]*$/u.test(cue.text)) {
      groups.push(group);
      group = [];
    }
  }
  if (group.length) groups.push(group);
  return groups.flatMap((group) => {
    let text = '';
    const offsets = group.map((c) => {
      const start = text.length;
      text += c.text + ' ';
      return { cue: c, start, end: text.length - 1 };
    });
    text = text.trim();
    return splitClauseRanges(text, options).map((range) => {
      const overlapping = offsets.filter((o) => o.end > range.start && o.start < range.end);
      const first = overlapping[0]!,
        last = overlapping.at(-1)!;
      const ratio = (offset: number, o: typeof first) =>
        Math.max(0, Math.min(1, (offset - o.start) / (o.end - o.start)));
      const startMs = Math.round(
        first.cue.startMs + (first.cue.endMs - first.cue.startMs) * ratio(range.start, first),
      );
      const endMs = Math.round(
        last.cue.startMs + (last.cue.endMs - last.cue.startMs) * ratio(range.end, last),
      );
      return {
        text: text.slice(range.start, range.end),
        translation: overlapping
          .map((o) => o.cue.translation)
          .filter(Boolean)
          .join(''),
        startMs,
        endMs,
        confidence:
          range.start > first.start ||
          range.end < last.end ||
          overlapping.some((o) => o.cue.confidence === null)
            ? null
            : Math.min(...overlapping.map((o) => o.cue.confidence!)),
      };
    });
  });
}
