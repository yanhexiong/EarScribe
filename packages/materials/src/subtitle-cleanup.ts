import { isSupportedNoiseVariant } from './subtitle-observation-normalization.js';
import { isSubtitleTranslationLine } from './chinese-subtitle-review.js';
import type { SubtitleOcrPreviewFrame, SubtitleOcrPreviewLine } from '@listening/contracts';
import {
  isolatedUnknownFragment,
  learnCaptionAxis,
  trimOffCentreCaptionText,
} from './subtitle-caption-axis.js';

/** OCR detection boxes are not in reading order: a right-hand fragment can be 1px higher. */
export function sortOcrReadingOrder(lines: SubtitleOcrPreviewLine[]): SubtitleOcrPreviewLine[] {
  if (lines.some((l) => !l.bounds)) return lines;
  const rows: SubtitleOcrPreviewLine[][] = [];
  for (const line of [...lines].sort((a, b) => a.bounds!.top - b.bounds!.top)) {
    const b = line.bounds!;
    const row = rows.find((r) =>
      r.some((l) => {
        const a = l.bounds!;
        return (
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >=
          Math.min(a.bottom - a.top, b.bottom - b.top) * 0.5
        );
      }),
    );
    if (row) row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.bounds!.left - b.bounds!.left));
}

type BilingualCaptionPair = {
  atMs: number;
  zh: SubtitleOcrPreviewLine;
  english: SubtitleOcrPreviewLine;
  offset: number;
  height: number;
  centerX: number;
  centerY: number;
};
type BilingualLayout = { translations: SubtitleOcrPreviewLine[]; pairs: BilingualCaptionPair[] };

interface BilingualCaptionBand {
  offset: number;
  height: number;
}

interface AbsoluteBilingualCaptionBand {
  centerX: number;
  centerY: number;
  height: number;
  centerXMAD: number;
  centerYMAD: number;
  heightMAD: number;
}

type SubtitleRemovalReason =
  | 'small_background_text'
  | 'url_overlay'
  | 'unsupported_short_fragment'
  | 'isolated_unknown_fragment'
  | 'outside_bilingual_caption_band'
  | 'off_centre_background'
  | 'off_centre_affix';

interface SubtitleCleanupContext {
  frames: SubtitleOcrPreviewFrame[];
  dominantHeight: number | null;
  bilingualLayout: Map<number, BilingualLayout>;
  bilingualBand: BilingualCaptionBand | null;
  absoluteBilingualBand: AbsoluteBilingualCaptionBand | null;
  visualPeers: Map<number, SubtitleOcrPreviewFrame[]>;
  removed: Array<{ atMs: number; text: string; reason: SubtitleRemovalReason }>;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function medianAbsoluteDeviation(values: number[], centre = median(values)) {
  return median(values.map((value) => Math.abs(value - centre)));
}

function bilingualCaptionLayout(
  frames: SubtitleOcrPreviewFrame[],
  minCaptionHeight: number | null,
) {
  return new Map(
    frames.map((frame) => {
      const translations = frame.lines.filter(
        (line) =>
          isSubtitleTranslationLine(line) &&
          line.bounds &&
          (line.text.match(/\p{Script=Han}/gu)?.length ?? 0) >= 4,
      );
      const pairs = translations.flatMap((zh) => {
        const zhBounds = zh.bounds!;
        const zhHeight = zhBounds.bottom - zhBounds.top;
        const zhCentre = (zhBounds.top + zhBounds.bottom) / 2;
        const width = zhBounds.right - zhBounds.left;
        const candidates = frame.lines.flatMap((line) => {
          if (line.language !== 'en' || !line.kept || !line.bounds || line.text.length < 12)
            return [];
          const bounds = line.bounds;
          const height = bounds.bottom - bounds.top;
          const overlap =
            Math.min(bounds.right, zhBounds.right) - Math.max(bounds.left, zhBounds.left);
          const belowGap = bounds.top - zhBounds.bottom;
          const aboveGap = zhBounds.top - bounds.bottom;
          const adjacentBelow = belowGap >= -5 && belowGap <= zhHeight * 1.5;
          const adjacentAbove = aboveGap >= -5 && aboveGap <= height * 1.5;
          if (
            height <= 0 ||
            (minCaptionHeight != null && height < minCaptionHeight) ||
            overlap < Math.min(bounds.right - bounds.left, width) * 0.5 ||
            (!adjacentBelow && !adjacentAbove)
          )
            return [];
          const centre = (bounds.top + bounds.bottom) / 2;
          return [
            {
              line,
              gap: adjacentBelow ? Math.max(0, belowGap) : Math.max(0, aboveGap),
              offset: centre - zhCentre,
              height,
            },
          ];
        });
        candidates.sort((a, b) => a.gap - b.gap);
        const best = candidates[0];
        return best
          ? [
              {
                atMs: frame.atMs,
                zh,
                english: best.line,
                offset: best.offset,
                height: best.height,
                centerX: (best.line.bounds!.left + best.line.bounds!.right) / 2,
                centerY: (best.line.bounds!.top + best.line.bounds!.bottom) / 2,
              },
            ]
          : [];
      });
      return [frame.atMs, { translations, pairs }] as const;
    }),
  );
}

function learnBilingualCaptionBand(
  layout: Map<number, BilingualLayout>,
): BilingualCaptionBand | null {
  const pairs = [...layout.values()].flatMap((frame) => frame.pairs);
  if (pairs.length < 20) return null;
  const above = pairs.filter((pair) => pair.offset < 0);
  const below = pairs.filter((pair) => pair.offset >= 0);
  const direction = above.length > below.length ? above : below;
  if (direction.length < 20 || direction.length / pairs.length < 0.8) return null;
  return {
    offset: median(direction.map((pair) => pair.offset)),
    height: median(direction.map((pair) => pair.height)),
  };
}

function learnAbsoluteBilingualCaptionBand(
  layout: Map<number, BilingualLayout>,
): AbsoluteBilingualCaptionBand | null {
  const pairs = [...layout.values()].flatMap((frame) => frame.pairs);
  if (new Set(pairs.map((pair) => pair.atMs)).size < 20) return null;
  const above = pairs.filter((pair) => pair.offset < 0);
  const below = pairs.filter((pair) => pair.offset >= 0);
  const direction = above.length > below.length ? above : below;
  if (direction.length < 20 || direction.length / pairs.length < 0.8) return null;

  const centerXs = direction.map((pair) => pair.centerX);
  const centerYs = direction.map((pair) => pair.centerY);
  const heights = direction.map((pair) => pair.height);
  const band = {
    centerX: median(centerXs),
    centerY: median(centerYs),
    height: median(heights),
    centerXMAD: medianAbsoluteDeviation(centerXs),
    centerYMAD: medianAbsoluteDeviation(centerYs),
    heightMAD: medianAbsoluteDeviation(heights),
  };
  if (
    band.centerXMAD > band.height * 0.2 ||
    band.centerYMAD > band.height * 0.2 ||
    band.heightMAD > band.height * 0.25
  )
    return null;
  return band;
}

function mergeAdjacentEnglishBounds(
  frame: SubtitleOcrPreviewFrame,
  line: SubtitleOcrPreviewLine,
): NonNullable<SubtitleOcrPreviewLine['bounds']> | null {
  if (!line.bounds) return null;
  const english = frame.lines
    .filter((candidate) => candidate.kept && candidate.language === 'en' && candidate.bounds)
    .sort((a, b) => a.bounds!.left - b.bounds!.left);
  const index = english.indexOf(line);
  if (index < 0) return line.bounds;
  const selected = [line];
  const joins = (left: SubtitleOcrPreviewLine, right: SubtitleOcrPreviewLine) => {
    const a = left.bounds!;
    const b = right.bounds!;
    const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    const height = Math.min(a.bottom - a.top, b.bottom - b.top);
    return overlap >= height * 0.5 && b.left - a.right <= Math.max(height * 2, 24);
  };
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    if (!joins(english[cursor]!, english[cursor + 1]!)) break;
    selected.unshift(english[cursor]!);
  }
  for (let cursor = index + 1; cursor < english.length; cursor++) {
    if (!joins(english[cursor - 1]!, english[cursor]!)) break;
    selected.push(english[cursor]!);
  }
  return selected.reduce(
    (bounds, part) => ({
      left: Math.min(bounds.left, part.bounds!.left),
      top: Math.min(bounds.top, part.bounds!.top),
      right: Math.max(bounds.right, part.bounds!.right),
      bottom: Math.max(bounds.bottom, part.bounds!.bottom),
    }),
    { ...line.bounds },
  );
}

function matchesAbsoluteCaptionBand(
  bounds: NonNullable<SubtitleOcrPreviewLine['bounds']>,
  band: AbsoluteBilingualCaptionBand,
) {
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  const height = bounds.bottom - bounds.top;
  return (
    Math.abs(centerX - band.centerX) <= Math.max(band.height * 1.25, band.centerXMAD * 3) &&
    Math.abs(centerY - band.centerY) <= Math.max(band.height * 0.2, band.centerYMAD * 3) &&
    Math.abs(height - band.height) <= Math.max(band.height * 0.25, band.heightMAD * 3)
  );
}

/** Learn the predominant subtitle glyph height from the selected crop, not a site-specific rule.
 * Raw frames remain unchanged. Geometry is evidence, not a guarantee that a line is a subtitle.
 */
export function cleanLocalSubtitleFrames(frames: SubtitleOcrPreviewFrame[]) {
  const heights = frames
    .flatMap((frame) => {
      const candidates = frame.lines.filter(
        (l) =>
          l.kept &&
          l.language === 'en' &&
          l.bounds &&
          l.text.length >= 12 &&
          (l.confidence ?? 0) >= 0.8,
      );
      return candidates.length
        ? [Math.max(...candidates.map((l) => l.bounds!.bottom - l.bounds!.top))]
        : [];
    })
    .sort((a, b) => a - b);
  const dominantHeight = heights.length >= 8 ? heights[Math.floor(heights.length / 2)]! : null;
  const removed: {
    atMs: number;
    text: string;
    reason:
      | 'small_background_text'
      | 'url_overlay'
      | 'unsupported_short_fragment'
      | 'isolated_unknown_fragment'
      | 'off_centre_background'
      | 'off_centre_affix'
      | 'outside_bilingual_caption_band'
      | 'off_centre_background'
      | 'off_centre_affix';
  }[] = [];
  const bilingualLayout = bilingualCaptionLayout(
    frames,
    dominantHeight == null ? null : dominantHeight * 0.85,
  );
  const bilingualBand = learnBilingualCaptionBand(bilingualLayout);
  const absoluteBilingualBand = learnAbsoluteBilingualCaptionBand(bilingualLayout);
  const visualPeers = new Map<number, SubtitleOcrPreviewFrame[]>();
  for (const frame of frames)
    if (frame.visualGroupStartMs != null) {
      const peers = visualPeers.get(frame.visualGroupStartMs) ?? [];
      peers.push(frame);
      visualPeers.set(frame.visualGroupStartMs, peers);
    }
  const context: SubtitleCleanupContext = {
    frames,
    dominantHeight,
    bilingualLayout,
    bilingualBand,
    absoluteBilingualBand,
    visualPeers,
    removed,
  };
  const cleaned = frames.map((frame) => ({
    ...frame,
    lines: frame.lines.map((line) => {
      if (!line.kept || line.language !== 'en') return line;
      const reason = subtitleRemovalReason(context, frame, line);
      if (!reason) return line;
      removed.push({
        atMs: frame.atMs,
        text: line.text,
        reason,
      });
      return { ...line, kept: false };
    }),
  }));
  const pairedCaptionCount = [...bilingualLayout.values()].reduce(
    (count, layout) => count + layout.pairs.length,
    0,
  );
  const axisFrames =
    pairedCaptionCount >= 20
      ? cleaned.map((frame) => {
          const paired = new Set(
            (bilingualLayout.get(frame.atMs)?.pairs ?? []).map((pair) => pair.english),
          );
          return {
            ...frame,
            lines: frame.lines.map((line) =>
              line.language === 'en' && !paired.has(line) ? { ...line, kept: false } : line,
            ),
          };
        })
      : cleaned;
  const axis = learnCaptionAxis(axisFrames, dominantHeight);
  const trimmed = trimOffCentreCaptionText(cleaned, axis, dominantHeight);
  removed.push(...trimmed.removed);
  return {
    frames: trimmed.frames.map((f) => ({ ...f, lines: sortOcrReadingOrder(f.lines) })),
    removed,
    dominantHeight,
    captionCentre: axis?.centre ?? null,
  };
}

function matchesCaptionBand(
  line: SubtitleOcrPreviewLine,
  translation: SubtitleOcrPreviewLine,
  band: BilingualCaptionBand,
): boolean {
  if (!line.bounds || !translation.bounds) return false;
  const lineHeight = line.bounds.bottom - line.bounds.top;
  const lineCentre = (line.bounds.top + line.bounds.bottom) / 2;
  const zhCentre = (translation.bounds.top + translation.bounds.bottom) / 2;
  const error = Math.abs(lineCentre - zhCentre - band.offset);
  const overlap =
    Math.min(line.bounds.right, translation.bounds.right) -
    Math.max(line.bounds.left, translation.bounds.left);
  return (
    error <= band.height * 0.5 &&
    (lineHeight >= band.height * 0.85 || error <= band.height * 0.25) &&
    overlap >=
      Math.min(
        line.bounds.right - line.bounds.left,
        translation.bounds.right - translation.bounds.left,
      ) *
        0.5
  );
}

function supportedInline(
  context: SubtitleCleanupContext,
  frame: SubtitleOcrPreviewFrame,
  line: SubtitleOcrPreviewLine,
): boolean {
  if (
    !line.bounds ||
    (line.confidence ?? 0) < 0.9 ||
    line.text.trim().split(/\s+/).length > 2 ||
    context.dominantHeight == null
  )
    return false;
  const bounds = line.bounds;
  return frame.lines.some((main) => {
    const mainBounds = main.bounds;
    if (
      main === line ||
      !main.kept ||
      main.language !== 'en' ||
      !mainBounds ||
      mainBounds.bottom - mainBounds.top < context.dominantHeight! * 0.7
    )
      return false;
    if (bounds.left >= mainBounds.left) return false;
    const overlap =
      Math.min(mainBounds.bottom, bounds.bottom) - Math.max(mainBounds.top, bounds.top);
    const gap =
      bounds.left < mainBounds.left
        ? mainBounds.left - bounds.right
        : bounds.left - mainBounds.right;
    if (
      overlap < Math.min(mainBounds.bottom - mainBounds.top, bounds.bottom - bounds.top) * 0.7 ||
      gap > context.dominantHeight! * 2 ||
      gap < -context.dominantHeight!
    )
      return false;
    const combined = (
      bounds.left < mainBounds.left ? line.text + ' ' + main.text : main.text + ' ' + line.text
    )
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    return (context.visualPeers.get(frame.visualGroupStartMs!) ?? []).some(
      (peer) =>
        (peer.recognitionAtMs ?? peer.atMs) !== (frame.recognitionAtMs ?? frame.atMs) &&
        peer.lines.some(
          (candidate) =>
            candidate.kept &&
            candidate.language === 'en' &&
            (candidate.confidence ?? 0) >= 0.9 &&
            candidate.text.toLowerCase().replace(/\s+/g, ' ').trim() === combined,
        ),
    );
  });
}

function subtitleRemovalReason(
  context: SubtitleCleanupContext,
  frame: SubtitleOcrPreviewFrame,
  line: SubtitleOcrPreviewLine,
): SubtitleRemovalReason | null {
  const layout = context.bilingualLayout.get(frame.atMs) ?? { translations: [], pairs: [] };
  const pairedCaption = layout.pairs.some(
    (pair) =>
      pair.english === line &&
      (!context.bilingualBand || matchesCaptionBand(line, pair.zh, context.bilingualBand)),
  );
  const captionBandMatches = line.bounds
    ? layout.translations.some((translation) => {
        const pair = layout.pairs.find((candidate) => candidate.zh === translation);
        const band = context.bilingualBand ?? pair;
        return band ? matchesCaptionBand(line, translation, band) : false;
      })
    : false;
  const url =
    /^(?:https?:\/\/|www\.)\S+$/i.test(line.text.trim()) ||
    /^\S+\.(?:com|org|net|io|dev)\/\S*$/i.test(line.text.trim());
  const small =
    context.dominantHeight != null &&
    line.bounds &&
    line.bounds.bottom - line.bounds.top < context.dominantHeight * 0.7 &&
    !pairedCaption &&
    !captionBandMatches &&
    !supportedInline(context, frame, line);
  const outsideBilingualCaptionBand =
    !pairedCaption &&
    line.bounds &&
    (layout.translations.length > 0
      ? (layout.pairs.length > 0 || context.bilingualBand != null) && !captionBandMatches
      : context.absoluteBilingualBand != null &&
        !matchesAbsoluteCaptionBand(
          mergeAdjacentEnglishBounds(frame, line)!,
          context.absoluteBilingualBand,
        ));
  const token = line.text.toLowerCase().replace(/[^a-z]/g, '');
  const peers = context.visualPeers.get(frame.visualGroupStartMs!) ?? [];
  const shortNoise =
    frame.visualGroupStartMs != null &&
    token.length > 0 &&
    token.length <= 2 &&
    !/^(?:i|a|ok|no|oh|ah|hi|go|so|we|he|it|is|in|on|of|to|do|be|by|my|me|us|up|an|as|at|or|if)$/.test(
      token,
    ) &&
    (line.confidence ?? 0) < 0.8 &&
    !peers.some((peer) =>
      peer.lines.some(
        (candidate) =>
          candidate.kept && candidate.language === 'en' && (candidate.confidence ?? 0) >= 0.8,
      ),
    ) &&
    !peers.some(
      (peer) =>
        !peer.observationOnly &&
        (peer.recognitionAtMs ?? peer.atMs) !== (frame.recognitionAtMs ?? frame.atMs) &&
        Math.abs((peer.recognitionAtMs ?? peer.atMs) - (frame.recognitionAtMs ?? frame.atMs)) >=
          200 &&
        Math.abs((peer.recognitionAtMs ?? peer.atMs) - (frame.recognitionAtMs ?? frame.atMs)) <=
          500 &&
        peer.lines.some(
          (candidate) =>
            candidate.kept &&
            candidate.language === 'en' &&
            candidate.text.toLowerCase().replace(/[^a-z]/g, '') === token,
        ),
    );
  const isolated =
    !url &&
    !small &&
    !outsideBilingualCaptionBand &&
    !shortNoise &&
    isolatedUnknownFragment(context.frames, frame, line);
  if (!url && !small && !outsideBilingualCaptionBand && !shortNoise && !isolated) return null;
  return url
    ? 'url_overlay'
    : small
      ? 'small_background_text'
      : outsideBilingualCaptionBand
        ? 'outside_bilingual_caption_band'
        : shortNoise
          ? 'unsupported_short_fragment'
          : 'isolated_unknown_fragment';
}

import { distance } from 'fastest-levenshtein';
import { isKnownEnglishWord, repairOcrSpacing } from './spelling.js';
import type { SubtitleCue } from './subtitle-cues.js';
const normalized = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+(?:'[a-z]+)*/g) ?? [];
export function conflictingSubtitleNumbers(a: string, b: string) {
  const signature = (text: string) =>
    words(text)
      .filter((w) => /\d/.test(w))
      .map((w) =>
        w.replace(/^(\d+[pk])([a-z]{3,})$/, (whole, unit: string, suffix: string) =>
          isKnownEnglishWord(suffix) ? unit : whole,
        ),
      );
  const x = signature(a),
    y = signature(b);
  return x.length > 0 && y.length > 0 && x.join(' ') !== y.join(' ');
}
export function lexicalChange(a: string, b: string) {
  const x = words(a),
    y = words(b);
  let start = 0;
  while (start < Math.min(x.length, y.length) && x[start] === y[start]) start++;
  let endX = x.length,
    endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) {
    endX--;
    endY--;
  }
  const changed = [...x.slice(start, endX), ...y.slice(start, endY)];
  const numericEdit = conflictingSubtitleNumbers(a, b);
  return changed.length > 0 && (changed.every(isKnownEnglishWord) || numericEdit);
}

type FrameText = (frame: SubtitleOcrPreviewFrame) => string;

interface VisualCandidate {
  frame: SubtitleOcrPreviewFrame;
  count: number;
  confidence: number;
}

interface SubtitleCueVariant {
  text: string;
  translation: string;
  confidence: number | null;
  count: number;
}

interface SubtitleCueGroup {
  startMs: number;
  endMs: number;
  observations: Set<number>;
  variants: Map<string, SubtitleCueVariant>;
}

interface SubtitleRepair {
  atMs: number;
  original: string;
  replacement: string;
  reason: string;
}

interface SubtitleMergeContext {
  frames: SubtitleOcrPreviewFrame[];
  stepMs: number;
  endMs: number;
  frameText: FrameText;
  visualGroups: Map<number, SubtitleOcrPreviewFrame[]>;
  winners: Map<number, SubtitleOcrPreviewFrame>;
  majority: Set<number>;
  visualRepairs: SubtitleRepair[];
  transientRepairs: SubtitleRepair[];
}

function subtitleFrameText(frame: SubtitleOcrPreviewFrame): string {
  return repairOcrSpacing(
    frame.lines
      .filter((line) => line.kept)
      .map((line) => line.text)
      .join(' '),
  ).text;
}

function createMergeContext(
  frames: SubtitleOcrPreviewFrame[],
  stepMs: number,
  endMs: number,
  frameText: FrameText,
): SubtitleMergeContext {
  const visualGroups = groupFramesByVisual(frames);
  const { winners, majority } = chooseVisualWinners(frames, visualGroups, stepMs, frameText);
  return {
    frames,
    stepMs,
    endMs,
    frameText,
    visualGroups,
    winners,
    majority,
    visualRepairs: [],
    transientRepairs: [],
  };
}

function groupFramesByVisual(
  frames: SubtitleOcrPreviewFrame[],
): Map<number, SubtitleOcrPreviewFrame[]> {
  const groups = new Map<number, SubtitleOcrPreviewFrame[]>();
  for (const frame of frames)
    if (frame.visualGroupStartMs != null) {
      const group = groups.get(frame.visualGroupStartMs) ?? [];
      group.push(frame);
      groups.set(frame.visualGroupStartMs, group);
    }
  return groups;
}

function chooseVisualWinners(
  frames: SubtitleOcrPreviewFrame[],
  visualGroups: Map<number, SubtitleOcrPreviewFrame[]>,
  stepMs: number,
  frameText: FrameText,
): { winners: Map<number, SubtitleOcrPreviewFrame>; majority: Set<number> } {
  const winners = new Map<number, SubtitleOcrPreviewFrame>();
  const majority = new Set<number>();
  for (const [groupId, group] of visualGroups) {
    const candidates = collectVisualCandidates(group, frameText);
    const winner = chooseVisualWinner(frames, group, candidates, stepMs, frameText);
    const support = candidates.find((candidate) => candidate.frame === winner)?.count ?? 0;
    const visibleCount = candidates
      .filter((candidate) => frameText(candidate.frame))
      .reduce((count, candidate) => count + candidate.count, 0);
    if (support >= 2 && support > visibleCount / 2) majority.add(groupId);
    winners.set(groupId, winner);
  }
  return { winners, majority };
}

function collectVisualCandidates(
  group: SubtitleOcrPreviewFrame[],
  frameText: FrameText,
): VisualCandidate[] {
  const candidates = new Map<string, VisualCandidate>();
  const observations = new Set<number>();
  for (const frame of group) {
    const observation = frame.recognitionAtMs ?? frame.atMs;
    if (observations.has(observation)) continue;
    observations.add(observation);
    if (
      frame.observationOnly &&
      (words(frameText(frame)).length < 5 ||
        frame.lines.filter((line) => line.kept).some((line) => (line.confidence ?? 0) < 0.8))
    )
      continue;
    const key = normalized(frameText(frame));
    if (frame.observationOnly && key && !supportedByNormalObservation(group, frame, key, frameText))
      continue;
    const confidence = Math.min(
      ...frame.lines.filter((line) => line.kept).map((line) => line.confidence ?? 0),
      1,
    );
    const previous = candidates.get(key);
    candidates.set(key, {
      frame: !previous || confidence > previous.confidence ? frame : previous.frame,
      count: (previous?.count ?? 0) + 1,
      confidence: Math.max(confidence, previous?.confidence ?? 0),
    });
  }
  return [...candidates.values()];
}

function supportedByNormalObservation(
  group: SubtitleOcrPreviewFrame[],
  frame: SubtitleOcrPreviewFrame,
  key: string,
  frameText: FrameText,
): boolean {
  return group.some((peer) => {
    if (peer.observationOnly) return false;
    const peerKey = normalized(frameText(peer));
    return peerKey !== '' && distance(peerKey, key) / Math.max(peerKey.length, key.length) <= 0.25;
  });
}

function chooseVisualWinner(
  frames: SubtitleOcrPreviewFrame[],
  group: SubtitleOcrPreviewFrame[],
  candidates: VisualCandidate[],
  stepMs: number,
  frameText: FrameText,
): SubtitleOcrPreviewFrame {
  let winner = [...candidates].sort(
    (left, right) => right.count - left.count || right.confidence - left.confidence,
  )[0]!.frame;
  if (
    !frameText(winner) &&
    group.every((frame) => frame.recognitionAtMs != null) &&
    group.at(-1)!.atMs - group[0]!.atMs + stepMs <= 2250
  ) {
    const visible = candidates.filter((candidate) => frameText(candidate.frame));
    const preceding = frames.findLast((frame) => frame.atMs < group[0]!.atMs);
    const candidate = visible[0];
    if (
      visible.length === 1 &&
      candidate &&
      candidate.confidence >= 0.9 &&
      words(frameText(candidate.frame)).length >= 3 &&
      preceding &&
      group[0]!.atMs - preceding.atMs === stepMs &&
      normalized(frameText(preceding)) === normalized(frameText(candidate.frame))
    )
      winner = candidate.frame;
  }
  return winner;
}

function repairVisualConsensus(context: SubtitleMergeContext): SubtitleOcrPreviewFrame[] {
  return context.frames
    .map((frame) => repairVisualFrame(frame, context))
    .filter((frame) => !frame.observationOnly);
}

function repairVisualFrame(
  frame: SubtitleOcrPreviewFrame,
  context: SubtitleMergeContext,
): SubtitleOcrPreviewFrame {
  const groupId = frame.visualGroupStartMs;
  const winner = groupId == null ? undefined : context.winners.get(groupId);
  const currentText = context.frameText(frame);
  if (!winner) return frame;
  const winnerText = context.frameText(winner);
  if (!winnerText || normalized(currentText) === normalized(winnerText)) return frame;
  if (!currentText && words(winnerText).length <= 2) return frame;
  if (
    winner.observationOnly &&
    (words(winnerText).length < 5 ||
      winner.lines.filter((line) => line.kept).some((line) => (line.confidence ?? 0) < 0.8))
  )
    return frame;
  if (
    currentText &&
    lexicalChange(currentText, winnerText) &&
    !(context.majority.has(groupId!) && isSupportedNoiseVariant(currentText, winnerText))
  )
    return frame;
  context.visualRepairs.push({
    atMs: frame.atMs,
    original: currentText,
    replacement: winnerText,
    reason: 'unchanged_visual_group_consensus',
  });
  return {
    ...frame,
    lines: [
      ...frame.lines.filter((line) => !line.kept),
      ...winner.lines.filter((line) => line.kept),
    ],
  };
}

function repairTransientFrames(
  frames: SubtitleOcrPreviewFrame[],
  context: SubtitleMergeContext,
): SubtitleOcrPreviewFrame[] {
  const texts = frames.map(context.frameText);
  return frames.map((frame, index) => repairTransientFrame(frames, texts, frame, index, context));
}

function repairTransientFrame(
  frames: SubtitleOcrPreviewFrame[],
  texts: string[],
  frame: SubtitleOcrPreviewFrame,
  index: number,
  context: SubtitleMergeContext,
): SubtitleOcrPreviewFrame {
  const { stepMs, frameText } = context;
  let left = index - 1;
  let right = index + 1;
  while (left >= 0 && !texts[left] && frame.atMs - frames[left]!.atMs <= 750) left--;
  while (right < frames.length && !texts[right] && frames[right]!.atMs - frame.atMs <= 750) right++;
  if (
    left < 0 ||
    right >= frames.length ||
    frame.atMs - frames[left]!.atMs > 750 ||
    frames[right]!.atMs - frame.atMs > 750
  )
    return frame;
  const before = texts[left]!;
  const after = texts[right]!;
  const now = texts[index]!;
  if (
    !before ||
    normalized(before) !== normalized(after) ||
    normalized(now) === normalized(before) ||
    frames[right]!.atMs - frames[left]!.atMs > 3 * stepMs
  )
    return frame;
  const confidence = (item: SubtitleOcrPreviewFrame) =>
    Math.min(...item.lines.filter((line) => line.kept).map((line) => line.confidence ?? 0));
  const fragment =
    normalized(before).includes(normalized(now)) &&
    normalized(now).length >= normalized(before).length * 0.5;
  const contentWords = words(now).filter((word) => word.length > 1 && !/\d/.test(word));
  const unreadableFlash =
    contentWords.length >= 5 &&
    contentWords.filter(isKnownEnglishWord).length / contentWords.length < 0.25 &&
    confidence(frame) < 0.75 &&
    confidence(frames[left]!) >= 0.9 &&
    confidence(frames[right]!) >= 0.9 &&
    (frames[left]!.recognitionAtMs ?? frames[left]!.atMs) !==
      (frames[right]!.recognitionAtMs ?? frames[right]!.atMs);
  const corrupted =
    unreadableFlash ||
    !now ||
    ((!lexicalChange(before, now) || fragment) &&
      (confidence(frame) < Math.min(confidence(frames[left]!), confidence(frames[right]!)) - 0.04 ||
        distance(normalized(before), normalized(now)) /
          Math.max(normalized(before).length, normalized(now).length) <
          0.3));
  if (!corrupted || (!now && words(before).length <= 2)) return frame;
  context.transientRepairs.push({
    atMs: frame.atMs,
    original: now,
    replacement: before,
    reason: now ? 'transient_overlap_or_ocr_jitter' : 'short_ocr_dropout',
  });
  return {
    ...frame,
    lines: [
      ...frame.lines.filter((line) => !line.kept),
      ...frames[left]!.lines.filter((line) => line.kept),
    ],
  };
}

function mergeStableFrames(
  frames: SubtitleOcrPreviewFrame[],
  context: SubtitleMergeContext,
): { cues: SubtitleCue[]; mergedVariants: number } {
  const groups: SubtitleCueGroup[] = [];
  let current: SubtitleCueGroup | undefined;
  let mergedVariants = 0;
  for (const frame of frames) {
    const text = context.frameText(frame);
    if (!text) continue;
    const result = appendSubtitleFrame(groups, current, frame, text, context);
    current = result.current;
    mergedVariants += result.mergedVariants;
  }
  const cues = groups.map((group) => ({
    ...bestCueVariant(group),
    startMs: group.startMs,
    endMs: group.endMs,
  }));
  return { cues, mergedVariants };
}

function appendSubtitleFrame(
  groups: SubtitleCueGroup[],
  current: SubtitleCueGroup | undefined,
  frame: SubtitleOcrPreviewFrame,
  text: string,
  context: SubtitleMergeContext,
): { current: SubtitleCueGroup; mergedVariants: number } {
  const key = normalized(text);
  const representative = current ? bestCueVariant(current) : undefined;
  const representativeKey = normalized(representative?.text ?? '');
  const lines = frame.lines.filter((line) => line.kept);
  const confidence = lines.every((line) => line.confidence != null)
    ? Math.min(...lines.map((line) => line.confidence!))
    : null;
  const partialOverlap =
    representative &&
    Math.min(representativeKey.length, key.length) >= 16 &&
    (representativeKey.includes(key) || key.includes(representativeKey)) &&
    Math.min(representativeKey.length, key.length) /
      Math.max(representativeKey.length, key.length) >=
      0.45 &&
    (confidence ?? 0) < (representative.confidence ?? 0) - 0.02;
  const similar =
    representativeKey === key ||
    Boolean(partialOverlap) ||
    (Math.min(representativeKey.length, key.length) >= 16 &&
      distance(representativeKey, key) / Math.max(representativeKey.length, key.length) <= 0.25 &&
      !lexicalChange(representative!.text, text));
  const shortRepeatGap =
    representative &&
    words(representative.text).length <= 2 &&
    current &&
    frame.atMs > current.endMs;
  let group = current;
  let mergedVariants = 0;
  if (!group || frame.atMs > group.endMs + 2 * context.stepMs || shortRepeatGap || !similar) {
    group = {
      startMs: frame.atMs,
      endMs: Math.min(context.endMs, frame.atMs + context.stepMs),
      variants: new Map(),
      observations: new Set(),
    };
    groups.push(group);
  } else {
    group.endMs = Math.min(context.endMs, frame.atMs + context.stepMs);
    if (representativeKey !== key) mergedVariants++;
  }
  addFrameVariant(group, key, text, confidence, frame);
  return { current: group, mergedVariants };
}

function addFrameVariant(
  group: SubtitleCueGroup,
  key: string,
  text: string,
  confidence: number | null,
  frame: SubtitleOcrPreviewFrame,
): void {
  const previous = group.variants.get(key);
  group.variants.set(key, {
    text: (confidence ?? 0) > (previous?.confidence ?? -1) ? text : previous!.text,
    translation: frame.lines
      .filter(isSubtitleTranslationLine)
      .map((line) => line.text)
      .join(''),
    confidence: Math.max(confidence ?? 0, previous?.confidence ?? 0) || null,
    count:
      (previous?.count ?? 0) + Number(!group.observations.has(frame.recognitionAtMs ?? frame.atMs)),
  });
  group.observations.add(frame.recognitionAtMs ?? frame.atMs);
}

function bestCueVariant(group: SubtitleCueGroup): SubtitleCueVariant {
  return [...group.variants.values()].sort(
    (left, right) => right.count - left.count || (right.confidence ?? 0) - (left.confidence ?? 0),
  )[0]!;
}
/** Choose an actually observed temporal consensus; never invent corrected wording.
 * Known lexical changes (including negation and I/a) remain separate subtitle cues.
 */
export function mergeLocalSubtitleFrames(
  frames: SubtitleOcrPreviewFrame[],
  stepMs: number,
  endMs: number,
) {
  const frameText = subtitleFrameText;
  const context = createMergeContext(frames, stepMs, endMs, frameText);
  const visuallyRepaired = repairVisualConsensus(context);
  const stableFrames = repairTransientFrames(visuallyRepaired, context);
  const merged = mergeStableFrames(stableFrames, context);
  return {
    ...merged,
    repairs: [...context.visualRepairs, ...context.transientRepairs],
  };
}
