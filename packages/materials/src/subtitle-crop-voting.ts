import type { SubtitleOcrPreviewFrame, SubtitleOcrPreviewLine } from '@listening/contracts';
import type { SubtitleCue } from './subtitle-cues.js';
import { alignSubtitleWords } from './subtitle-word-voting.js';
import { isKnownEnglishWord } from './spelling.js';
type Bounds = NonNullable<SubtitleOcrPreviewLine['bounds']>;
export interface CropWord {
  text: string;
  confidence: number;
  bounds: Bounds;
}
export interface CropObservation {
  atMs: number;
  words: CropWord[];
}
/** A neighboring smaller overlay can make DB detection drop the first subtitle word.
 * Spend supplemental observations on that geometry, not on every clean caption.
 */
export function planSubtitleCropObservations(
  cues: SubtitleCue[],
  frames: SubtitleOcrPreviewFrame[],
) {
  return cues.flatMap((cue) =>
    frames
      .filter(
        (f) =>
          f.atMs >= cue.startMs &&
          f.atMs < cue.endMs &&
          (f.recognitionAtMs ?? f.atMs) === f.atMs &&
          !f.observationOnly &&
          f.lines.some((main) => {
            const a = main.bounds;
            if (
              !a ||
              main.language !== 'en' ||
              main.text.split(/\s+/).length < 4 ||
              (main.confidence ?? 0) < 0.8
            )
              return false;
            const h = a.bottom - a.top;
            return f.lines.some((other) => {
              const b = other.bounds;
              if (other === main || !b || b.bottom - b.top >= 0.7 * h) return false;
              return (
                b.left < a.left &&
                a.left - b.right >= 0 &&
                a.left - b.right <= 1.5 * h &&
                Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= 0.3 * h
              );
            });
          }),
      )
      .sort(
        (a, b) =>
          Math.max(...b.lines.map((l) => l.confidence ?? 0)) -
          Math.max(...a.lines.map((l) => l.confidence ?? 0)),
      )
      .slice(0, 4)
      .map((f) => f.atMs),
  );
}
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9']/g, '');
/** A detector can omit a narrow first/last word without omitting its text line. */
export function isOnSubtitleLine(word: Bounds, line: Bounds): boolean {
  const height = line.bottom - line.top;
  const wordHeight = word.bottom - word.top;
  if (height <= 0 || wordHeight <= 0) return false;
  const ratio = wordHeight / height;
  const overlap = Math.max(0, Math.min(word.bottom, line.bottom) - Math.max(word.top, line.top));
  const gap = Math.max(0, line.left - word.right, word.left - line.right);
  return (
    ratio >= 0.6 &&
    ratio <= 1.4 &&
    overlap / Math.min(height, wordHeight) >= 0.7 &&
    gap <= 1.5 * height
  );
}
/** Supplemental crops can insert supported words, never delete or replace normal evidence. */
export function supplementCropWords(
  cues: SubtitleCue[],
  normal: SubtitleOcrPreviewFrame[],
  crops: CropObservation[],
) {
  const changes: { startMs: number; before: string; after: string; words: string[] }[] = [];
  const rejected: { atMs: number; word: string; reason: string }[] = [];
  return {
    cues: cues.map((cue) => {
      const base = cue.text.trim().split(/\s+/);
      if (base.length < 4) return cue;
      const slots = new Map<number, Map<string, { text: string; times: Set<number> }>>();
      const seen = new Set<number>();
      for (const crop of crops) {
        if (crop.atMs < cue.startMs || crop.atMs >= cue.endMs || seen.has(crop.atMs)) continue;
        seen.add(crop.atMs);
        const frame = normal.find(
          (f) => f.atMs === crop.atMs && (f.recognitionAtMs ?? f.atMs) === f.atMs,
        );
        const lines = frame?.lines.filter((l) => l.kept && l.language === 'en' && l.bounds) ?? [];
        const words = crop.words.filter((w) => {
          const inside = lines.some((l) => isOnSubtitleLine(w.bounds, l.bounds!));
          if (!inside)
            rejected.push({ atMs: crop.atMs, word: w.text, reason: 'outside_normal_english_line' });
          return inside && w.confidence >= 0.8;
        });
        const aligned = alignSubtitleWords(
          base,
          words.map((w) => w.text),
        );
        // All normal words must survive in order. A crop missing “not” is not insertion evidence.
        if (
          aligned.slots.some((s, i) => key(s) !== key(base[i]!)) ||
          aligned.gaps.flat().length !== 1
        )
          continue;
        aligned.gaps.forEach((gap, i) => {
          if (gap.length !== 1 || !isKnownEnglishWord(key(gap[0]!)) || /\d/.test(gap[0]!)) return;
          const candidates = slots.get(i) ?? new Map();
          const k = key(gap[0]!);
          const candidate = candidates.get(k) ?? { text: gap[0]!, times: new Set<number>() };
          candidate.times.add(crop.atMs);
          candidates.set(k, candidate);
          slots.set(i, candidates);
        });
      }
      const inserted: string[] = [];
      const output: string[] = [];
      for (let i = 0; i <= base.length; i++) {
        const candidates = [...(slots.get(i)?.values() ?? [])].filter((v) => v.times.size >= 2);
        if (candidates.length === 1) {
          output.push(candidates[0]!.text);
          inserted.push(candidates[0]!.text);
        }
        if (i < base.length) output.push(base[i]!);
      }
      if (!inserted.length) return cue;
      const after = output.join(' ');
      changes.push({ startMs: cue.startMs, before: cue.text, after, words: inserted });
      return { ...cue, text: after };
    }),
    changes,
    rejected,
  };
}
