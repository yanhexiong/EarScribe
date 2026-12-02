import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import type { SubtitleCue } from './subtitle-cues.js';
import { isKnownEnglishWord, repairOcrSpacing } from './spelling.js';

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9']/g, '');
const tokens = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const protectedWord = (s: string) =>
  /\d/.test(s) || /^(no|not|never|neither|nor|without|.*n't)$/.test(key(s));
const insertable = (s: string) => /^(a|an|the|of|to|in|on|at|for|with|and|or|is|it)$/.test(key(s));

/** Word edit alignment (ROVER-style confusion slots), scoped to an already merged cue. */
export function alignSubtitleWords(base: string[], observed: string[]) {
  const cost = Array.from({ length: base.length + 1 }, () => new Uint16Array(observed.length + 1));
  for (let i = 0; i <= base.length; i++) cost[i]![0] = i;
  for (let j = 0; j <= observed.length; j++) cost[0]![j] = j;
  for (let i = 1; i <= base.length; i++)
    for (let j = 1; j <= observed.length; j++)
      cost[i]![j] = Math.min(
        cost[i - 1]![j]! + 1,
        cost[i]![j - 1]! + 1,
        cost[i - 1]![j - 1]! + Number(key(base[i - 1]!) !== key(observed[j - 1]!)),
      );
  let i = base.length,
    j = observed.length;
  const slots = Array<string>(base.length).fill('');
  const gaps = Array.from({ length: base.length + 1 }, () => [] as string[]);
  while (i || j) {
    if (
      i &&
      j &&
      cost[i]![j] === cost[i - 1]![j - 1]! + Number(key(base[i - 1]!) !== key(observed[j - 1]!))
    )
      slots[--i] = observed[--j]!;
    else if (j && cost[i]![j] === cost[i]![j - 1]! + 1) gaps[i]!.unshift(observed[--j]!);
    else i--;
  }
  return { slots, gaps, distance: cost[base.length]![observed.length]! };
}
export interface SubtitleWordVoteChange {
  startMs: number;
  endMs: number;
  before: string;
  after: string;
  changedWords: number;
  observations: number;
  evidence: { atMs: number; text: string; confidence: number }[];
}
/** Vote only on cleaned, near-complete observations within this cue. Never join cue texts.
 * Content-word insertions, numeric/negation changes and deletion of observed words are
 * deliberately left for review: a majority of background/rolling fragments is not evidence.
 */
export function voteSubtitleWords(
  cues: SubtitleCue[],
  frames: SubtitleOcrPreviewFrame[],
  restoreSpacing = true,
) {
  const changes: SubtitleWordVoteChange[] = [];
  return {
    cues: cues.map((cue) => {
      const base = tokens(cue.text);
      if (base.length < 4) return cue;
      const observed = new Set<number>();
      const observations = frames
        .filter((f) => f.atMs >= cue.startMs && f.atMs < cue.endMs)
        .flatMap((f) => {
          const origin = f.recognitionAtMs ?? f.atMs;
          if (observed.has(origin)) return [];
          observed.add(origin);
          const lines = f.lines.filter((l) => l.kept && l.language === 'en');
          const raw = lines.map((l) => l.text).join(' ');
          const text = restoreSpacing ? repairOcrSpacing(raw).text : raw;
          const confidence = Math.min(...lines.map((l) => l.confidence ?? 1), 1);
          if (!text || confidence < 0.8) return [];
          const a = alignSubtitleWords(base, tokens(text));
          if (a.distance > Math.max(1, Math.floor(base.length * 0.2))) return [];
          // Different numbers/negation are distinct captions, not OCR alternatives.
          if (
            a.slots.some(
              (s, i) => key(s) !== key(base[i]!) && (protectedWord(s) || protectedWord(base[i]!)),
            ) ||
            a.gaps.some((g) => g.some(protectedWord))
          )
            return [];
          return [{ ...a, atMs: f.atMs, text, confidence }];
        });
      if (observations.length < 3) return cue;
      const choose = (values: string[], original: string) => {
        const votes = new Map<string, { value: string; count: number; weight: number }>();
        values.forEach((v, i) => {
          const k = key(v);
          const old = votes.get(k) ?? { value: v, count: 0, weight: 0 };
          old.count++;
          old.weight += observations[i]!.confidence;
          votes.set(k, old);
        });
        const winner = [...votes.values()].sort(
          (a, b) => b.count - a.count || b.weight - a.weight,
        )[0]!;
        return winner.count >= 2 && winner.count > observations.length / 2
          ? winner.value
          : original;
      };
      const output: string[] = [];
      let changedWords = 0;
      for (let i = 0; i <= base.length; i++) {
        const insertion = choose(
          observations.map((o) => o.gaps[i]!.join(' ')),
          '',
        );
        if (insertion && tokens(insertion).length === 1 && insertable(insertion)) {
          output.push(insertion);
          changedWords++;
        }
        if (i === base.length) break;
        const original = base[i]!;
        const voted = choose(
          observations.map((o) => o.slots[i]!),
          original,
        );
        // Do not silently change two plausible words, or delete an actual observed word.
        if (
          voted &&
          key(voted) !== key(original) &&
          !protectedWord(original) &&
          !isKnownEnglishWord(key(original)) &&
          !original
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(Boolean)
            .every(isKnownEnglishWord) &&
          isKnownEnglishWord(key(voted))
        ) {
          output.push(voted);
          changedWords++;
        } else output.push(original);
      }
      if (!changedWords) return cue;
      const after = output.join(' ');
      changes.push({
        startMs: cue.startMs,
        endMs: cue.endMs,
        before: cue.text,
        after,
        changedWords,
        observations: observations.length,
        evidence: observations.map(({ atMs, text, confidence }) => ({ atMs, text, confidence })),
      });
      return { ...cue, text: after };
    }),
    changes,
  };
}
