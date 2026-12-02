import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
import { isKnownEnglishWord, isFrequentEnglishWord } from './spelling.js';

const words = (s: string) => s.toLowerCase().match(/[a-z]+(?:['’][a-z]+)*/g) ?? [];
const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const separatorHeads = new Set(
  'a an the and or but only so very quite some any this that these those for to of in on with as if then there maybe'.split(
    ' ',
  ),
);
const compounds = new Set([
  'well-known',
  'well-being',
  'long-term',
  'short-term',
  'real-time',
  'open-source',
  'text-based',
  'built-in',
  'dial-up',
  'high-speed',
  'low-speed',
  'cut-down',
  'non-critical',
  'six-core',
]);
const protectedCompound = (s: string) =>
  compounds.has(s.toLowerCase()) ||
  /^(?:non|self|pre|post|anti|multi)-[a-z]+$/i.test(s) ||
  /^(?:one|two|three|four|five|six|eight|ten|twelve)-(?:core|bit|year)$/i.test(s);
export interface SubtitleObservationChange {
  atMs: number;
  visualGroupStartMs?: number;
  before: string;
  after: string;
  reason: 'dictionary_punctuation' | 'supported_word_split' | 'visual_majority';
  support: number;
}

/** Dictionary normalization keeps contractions, possessives and known productive compounds. */
export function normalizeSubtitlePunctuation(text: string): string {
  return text.replace(/[A-Za-z]+(?:[-'"’][A-Za-z]+)+/g, (token) => {
    if (
      (token.includes('-') && token === token.toUpperCase()) ||
      isKnownEnglishWord(token) ||
      protectedCompound(token) ||
      /['’](?:s|t|re|ve|ll|d|m)$/i.test(token)
    )
      return token;
    if (token.includes('-') && !separatorHeads.has(token.split('-')[0]!.toLowerCase()))
      return token;
    const parts = token.split(/([-'"]|’)/);
    for (let i = 1; i < parts.length; i += 2) {
      const left = parts[i - 1]!,
        right = parts[i + 1]!;
      if (
        !isKnownEnglishWord(left) ||
        !isKnownEnglishWord(right) ||
        (left.length === 1 && !/^[aAiI]$/.test(left)) ||
        (right.length === 1 && !/^[aAiI]$/.test(right))
      )
        continue;
      const pair = left + parts[i] + right;
      if (isKnownEnglishWord(pair) || protectedCompound(pair)) continue;
      // Do not strip balanced quotation syntax; an unmatched inter-word quote is OCR noise.
      if (parts[i] === '"' && (text.match(/"/g)?.length ?? 0) % 2 === 0) continue;
      parts[i] = ' ';
    }
    return parts.join('');
  });
}

/** An isolated internal pronoun after a possessive/auxiliary, or a clipped non-word edge,
 * can be a noise variant. Ordinary I/a, negation, numbers and grammatical word edits cannot. */
export function isSupportedNoiseVariant(original: string, majority: string): boolean {
  const a = words(original),
    b = words(majority);
  if (a.length < 5 || b.length < 5) return false;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  if (
    a.length === b.length &&
    i === 0 &&
    /^(?:x|d|id)$/.test(a[0]!) &&
    /^(?:x|d|id)$/.test(b[0]!) &&
    a.slice(1).join(' ') === b.slice(1).join(' ')
  )
    return true;
  if (a.length !== b.length + 1 || a.slice(i + 1).join(' ') !== b.slice(i).join(' ')) return false;
  const extra = a[i]!;
  if (/^(?:x|d|id)$/.test(extra) && (i === 0 || i === a.length - 1)) return true;
  return extra === 'i' && i > 0 && /(?:'s|'ll|'ve|'re)$/.test(a[i - 1]!);
}

/** Only peers in one visual group support a silent lexical repair. Original raw OCR remains available. */
export function normalizeSubtitleObservations(frames: SubtitleOcrPreviewFrame[]) {
  const changes: SubtitleObservationChange[] = [];
  const punctuation = frames.map((f) => ({
    ...f,
    lines: f.lines.map((l) => {
      if (!l.kept || l.language !== 'en') return l;
      const text = normalizeSubtitlePunctuation(l.text);
      if (text === l.text) return l;
      changes.push({
        atMs: f.atMs,
        visualGroupStartMs: f.visualGroupStartMs,
        before: l.text,
        after: text,
        reason: 'dictionary_punctuation',
        support: 1,
      });
      return { ...l, rawText: l.rawText ?? l.text, text };
    }),
  }));
  const groups = new Map<number, typeof punctuation>();
  for (const f of punctuation) {
    const id = f.visualGroupStartMs ?? f.atMs;
    const g = groups.get(id) ?? [];
    g.push(f);
    groups.set(id, g);
  }
  const result = punctuation.map((f) => {
    const peers = groups.get(f.visualGroupStartMs ?? f.atMs)!;
    const independent = [...new Map(peers.map((p) => [p.recognitionAtMs ?? p.atMs, p])).values()];
    return {
      ...f,
      lines: f.lines.map((l) => {
        if (!l.kept || l.language !== 'en') return l;
        if (/^(?:x(?: a)?|d|id)$/i.test(l.text.trim()) && (l.confidence ?? 1) < 0.8) {
          const main = f.lines.find(
            (q) => q !== l && q.kept && words(q.text).length >= 5 && (q.confidence ?? 0) >= 0.9,
          );
          const support = main
            ? independent.filter((p) =>
                p.lines.some(
                  (q) => q.kept && flat(q.text) === flat(main.text) && (q.confidence ?? 0) >= 0.9,
                ),
              ).length
            : 0;
          if (support >= 2 && support > independent.length / 2) {
            changes.push({
              atMs: f.atMs,
              visualGroupStartMs: f.visualGroupStartMs,
              before: l.text,
              after: '',
              reason: 'visual_majority',
              support,
            });
            return { ...l, kept: false };
          }
        }
        const text = l.text.replace(/[A-Za-z]+/g, (token, index) => {
          if (
            /[-'’"]/.test(l.text[index - 1] ?? '') ||
            /[-'’"]/.test(l.text[index + token.length] ?? '')
          )
            return token;
          if (isKnownEnglishWord(token) || /[a-z][A-Z]/.test(token)) return token;
          const candidates: string[] = [];
          for (let i = 1; i < token.length; i++) {
            const left = token.slice(0, i),
              right = token.slice(i);
            if (!isFrequentEnglishWord(left) || !isFrequentEnglishWord(right)) continue;
            const split = left + ' ' + right;
            const supported = independent.filter((p) =>
              p.lines.some(
                (q) =>
                  q.kept &&
                  flat(q.text) === flat(l.text) &&
                  new RegExp('\\b' + left + '\\s+' + right + '\\b', 'i').test(q.text),
              ),
            );
            if (supported.length) candidates.push(split);
          }
          return candidates.length === 1 ? candidates[0]! : token;
        });
        if (text === l.text) return l;
        changes.push({
          atMs: f.atMs,
          visualGroupStartMs: f.visualGroupStartMs,
          before: l.text,
          after: text,
          reason: 'supported_word_split',
          support: independent.length,
        });
        return { ...l, rawText: l.rawText ?? l.text, text };
      }),
    };
  });
  return { frames: result, changes };
}
