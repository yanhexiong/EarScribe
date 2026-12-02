import { isKnownEnglishWord } from './spelling.js';
import type { SubtitleOcrPreviewFrame, SubtitleOcrPreviewLine } from '@listening/contracts';

export interface CaptionAxis {
  centre: number;
  /** Widest observed OCR extent: the right edge of the selected region. */
  cropRight: number;
}
export interface OffCentreRemoval {
  atMs: number;
  text: string;
  reason: 'off_centre_background' | 'off_centre_affix';
}
interface Word {
  text: string;
  left: number;
  right: number;
  line: SubtitleOcrPreviewLine;
}

const isCaption = (l: SubtitleOcrPreviewLine, height: number) =>
  l.kept && l.language === 'en' && !!l.bounds && l.bounds.bottom - l.bounds.top >= height * 0.7;
const bare = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const unknownToken = (w: string) => {
  const b = bare(w);
  if (!b) return true;
  if (/\d/.test(b)) return false;
  return b.length === 1 ? !/^[aAI]$/.test(b) : !isKnownEnglishWord(b);
};

/** Burned-in captions share one horizontal centre. Learn it only when it is tight (a left-aligned
 * or moving caption style gives a wide spread and disables every off-centre rule). */
export function learnCaptionAxis(
  frames: SubtitleOcrPreviewFrame[],
  height: number | null,
): CaptionAxis | null {
  if (height == null) return null;
  const centres = frames
    .flatMap((f) =>
      f.lines.filter(
        (l) => isCaption(l, height) && l.text.length >= 12 && (l.confidence ?? 0) >= 0.9,
      ),
    )
    .map((l) => (l.bounds!.left + l.bounds!.right) / 2)
    .sort((a, b) => a - b);
  if (centres.length < 20) return null;
  const centre = centres[Math.floor(centres.length / 2)]!;
  const spread = centres.map((c) => Math.abs(c - centre)).sort((a, b) => a - b);
  if (spread[Math.floor(spread.length / 2)]! > height * 0.5) return null;
  const cropRight = Math.max(...frames.flatMap((f) => f.lines.map((l) => l.bounds?.right ?? 0)));
  return { centre, cropRight };
}

/** Inner known-word parts of a glued non-word ("thebut" → "but"), with their estimated edge. */
function innerParts(word: Word, keepRight: boolean) {
  if (!unknownToken(word.text)) return [];
  const chars = [...word.text];
  const pitch = (word.right - word.left) / chars.length;
  const parts: { text: string; edge: number }[] = [];
  for (let k = 1; k < chars.length; k++) {
    const text = (keepRight ? chars.slice(k) : chars.slice(0, k)).join('');
    if (bare(text).length >= 3 && isKnownEnglishWord(bare(text)))
      parts.push({ text, edge: word.left + k * pitch });
  }
  return parts;
}

/** Widest run of words whose extent is symmetric about the caption centre. Glued boundary tokens
 * may be split when the inner part is a known word and the split improves the symmetry. */
function centredWindow(words: Word[], centre: number, tolerance: number) {
  let best: {
    i: number;
    j: number;
    left: number;
    right: number;
    first: string;
    last: string;
  } | null = null;
  for (let i = 0; i < words.length; i++)
    for (let j = i; j < words.length; j++) {
      // A glued boundary token with a known inner word is cut there, never kept whole.
      const splitLeft = i > 0 ? innerParts(words[i]!, true) : [];
      const splitRight = j < words.length - 1 ? innerParts(words[j]!, false) : [];
      const lefts = splitLeft.length ? splitLeft : [{ edge: words[i]!.left, text: words[i]!.text }];
      const rights = splitRight.length
        ? splitRight
        : [{ edge: words[j]!.right, text: words[j]!.text }];
      for (const l of lefts)
        for (const r of rights) {
          if (i === j && (l.text !== words[i]!.text || r.text !== words[j]!.text)) continue;
          if (l.edge >= centre || r.edge <= centre) continue;
          if (Math.abs(centre - l.edge - (r.edge - centre)) > tolerance) continue;
          if (!best || r.edge - l.edge > best.right - best.left)
            best = { i, j, left: l.edge, right: r.edge, first: l.text, last: r.text };
        }
    }
  return best;
}

/** Remove text that a centred caption row cannot contain: short rows lying wholly on one side of
 * the caption centre (logos, page labels), and page text glued beside a centred caption. Needs OCR
 * word extents for trimming; raw text stays in `rawText` and every change is reported. Shifted
 * captions (for example beside a name banner) keep a minority centred run and are left alone. */
export function trimOffCentreCaptionText(
  frames: SubtitleOcrPreviewFrame[],
  axis: CaptionAxis | null,
  height: number | null,
) {
  const removed: OffCentreRemoval[] = [];
  if (!axis || height == null) return { frames, removed };
  const { centre, cropRight } = axis;
  const result = frames.map((frame) => {
    const captions = frame.lines.filter((l) => isCaption(l, height));
    if (!captions.length) return frame;
    const rows: SubtitleOcrPreviewLine[][] = [];
    for (const line of [...captions].sort((a, b) => a.bounds!.left - b.bounds!.left)) {
      const b = line.bounds!;
      const row = rows.find((r) =>
        r.some(
          (l) =>
            Math.min(l.bounds!.bottom, b.bottom) - Math.max(l.bounds!.top, b.top) >=
            Math.min(l.bounds!.bottom - l.bounds!.top, b.bottom - b.top) * 0.5,
        ),
      );
      if (row) row.push(line);
      else rows.push([line]);
    }
    const replaced = new Map<SubtitleOcrPreviewLine, SubtitleOcrPreviewLine>();
    for (const row of rows) {
      const left = Math.min(...row.map((l) => l.bounds!.left));
      const right = Math.max(...row.map((l) => l.bounds!.right));
      if (right < centre - height || left > centre + height) {
        if (row.flatMap((l) => l.text.split(/\s+/).filter(Boolean)).length > 3) continue;
        for (const l of row) {
          removed.push({ atMs: frame.atMs, text: l.text, reason: 'off_centre_background' });
          replaced.set(l, { ...l, kept: false });
        }
        continue;
      }
      if (row.some((l) => !l.wordSpans?.length)) continue;
      // A row reaching the region edge is a caption wider than the selection, not a lopsided one.
      if (left <= height * 0.5 || right >= cropRight - height * 0.5) continue;
      const words: Word[] = row.flatMap((line) => line.wordSpans!.map((w) => ({ ...w, line })));
      const window = centredWindow(words, centre, height * 0.75);
      if (!window || window.right - window.left < (right - left) * 0.6) continue;
      const whole =
        window.i === 0 &&
        window.j === words.length - 1 &&
        window.first === words[0]!.text &&
        window.last === words.at(-1)!.text;
      if (whole) continue;
      // Geometry alone cannot tell glued page text from a caption whose far words were missed by
      // the detector; each trimmed side needs its own evidence of being background.
      const sideEvidence = (side: Word[], glued: boolean, gap: number) =>
        !side.length ||
        glued ||
        gap >= height * 0.5 ||
        side.filter((w) => unknownToken(w.text)).length * 2 >= side.length;
      const before = words.slice(0, window.i);
      const after = words.slice(window.j + 1);
      if (
        !sideEvidence(
          before,
          window.first !== words[window.i]!.text,
          before.length ? window.left - before.at(-1)!.right : 0,
        ) ||
        !sideEvidence(
          after,
          window.last !== words[window.j]!.text,
          after.length ? after[0]!.left - window.right : 0,
        )
      )
        continue;
      for (const line of row) {
        const kept: { text: string; left: number; right: number }[] = [];
        const dropped: string[] = [];
        words.forEach((w, index) => {
          if (w.line !== line) return;
          if (index < window.i || index > window.j) {
            dropped.push(w.text);
            return;
          }
          let text = w.text,
            l = w.left,
            r = w.right;
          if (index === window.i && window.first !== w.text) {
            dropped.push(w.text.slice(0, w.text.length - window.first.length));
            text = window.first;
            l = window.left;
          }
          if (index === window.j && window.last !== text) {
            dropped.push(text.slice(window.last.length));
            text = window.last;
            r = window.right;
          }
          kept.push({ text, left: l, right: r });
        });
        if (!dropped.length) continue;
        removed.push({ atMs: frame.atMs, text: dropped.join(' '), reason: 'off_centre_affix' });
        if (!kept.length) {
          replaced.set(line, { ...line, kept: false });
          continue;
        }
        replaced.set(line, {
          ...line,
          rawText: line.rawText ?? line.text,
          text: kept.map((w) => w.text).join(' '),
          wordSpans: kept,
          bounds: {
            ...line.bounds!,
            left: Math.min(...kept.map((w) => w.left)),
            right: Math.max(...kept.map((w) => w.right)),
          },
        });
      }
    }
    return replaced.size
      ? { ...frame, lines: frame.lines.map((l) => replaced.get(l) ?? l) }
      : frame;
  });
  return { frames: result, removed };
}

/** A one-shot line of one or two unknown words (a T-shirt print, a logo) with no repeat in the
 * neighbouring half second is not caption speech; real captions stay on screen for many samples. */
export function isolatedUnknownFragment(
  frames: SubtitleOcrPreviewFrame[],
  frame: SubtitleOcrPreviewFrame,
  line: SubtitleOcrPreviewLine,
) {
  const tokens = line.text.split(/\s+/).map(bare).filter(Boolean);
  // One- and two-letter tokens belong to the short-fragment rule, which keeps real short words.
  if (
    !tokens.length ||
    tokens.length > 2 ||
    tokens.some((t) => t.length < 3) ||
    (line.confidence ?? 0) >= 0.95
  )
    return false;
  // Hyphen or punctuation joined parts ("special-interests") count as known when any part is.
  const parts = line.text.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  if (parts.some((t) => /\d/.test(t) || (t.length > 1 && isKnownEnglishWord(t)))) return false;
  const at = frame.recognitionAtMs ?? frame.atMs;
  const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const key = letters(line.text);
  return !frames.some(
    (f) =>
      (f.recognitionAtMs ?? f.atMs) !== at &&
      Math.abs((f.recognitionAtMs ?? f.atMs) - at) <= 500 &&
      f.lines.some((l) => l.kept && l.language === 'en' && letters(l.text).includes(key)),
  );
}
