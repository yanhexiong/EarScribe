import { distance } from 'fastest-levenshtein';
import type { SubtitleCue } from './subtitle-cues.js';
import { lexicalChange, conflictingSubtitleNumbers } from './subtitle-cleanup.js';
import { isKnownEnglishWord } from './spelling.js';
import type {
  SubtitleDeduplicationOptions,
  SubtitleMergeEvidence,
} from './subtitle-deduplication.js';

const tokens = (s: string) =>
  [...s.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)].map((m) => ({
    word: m[0].toLowerCase(),
    start: m.index!,
    end: m.index! + m[0].length,
  }));
const key = (s: string) =>
  tokens(s)
    .map((token) => token.word)
    .join(' ');
const contains = (a: string[], b: string[]) =>
  a.some((_, i) => b.every((word, j) => a[i + j] === word));

type MergeQuality = (cue: SubtitleCue) => number;
type MergeProposal = { reason: SubtitleMergeEvidence['reason']; merged: string };
type WordToken = ReturnType<typeof tokens>[number];
interface MergePairContext {
  previous: SubtitleCue;
  cue: SubtitleCue;
  options: SubtitleDeduplicationOptions;
  quality: MergeQuality;
  previousTokens: WordToken[];
  cueTokens: WordToken[];
  previousWords: string[];
  cueWords: string[];
  previousKey: string;
  cueKey: string;
}

function proposeMerge(
  previous: SubtitleCue,
  cue: SubtitleCue,
  options: SubtitleDeduplicationOptions,
  quality: MergeQuality,
): MergeProposal | null {
  if (conflictingSubtitleNumbers(previous.text, cue.text)) return null;
  const previousTokens = tokens(previous.text);
  const cueTokens = tokens(cue.text);
  const previousWords = previousTokens.map((token) => token.word);
  const cueWords = cueTokens.map((token) => token.word);
  const previousKey = key(previous.text);
  const cueKey = key(cue.text);
  const pair: MergePairContext = {
    previous,
    cue,
    options,
    quality,
    previousTokens,
    cueTokens,
    previousWords,
    cueWords,
    previousKey,
    cueKey,
  };
  if (
    pair.previousKey === pair.cueKey &&
    pair.previousKey &&
    (pair.previousTokens.length > 2 || pair.cue.startMs <= pair.previous.endMs)
  )
    return {
      reason: 'same_text',
      merged: pair.cue.text.length > pair.previous.text.length ? pair.cue.text : pair.previous.text,
    };
  if (
    Math.min(pair.previousTokens.length, pair.cueTokens.length) >= pair.options.minOverlapWords &&
    (contains(pair.previousWords, pair.cueWords) || contains(pair.cueWords, pair.previousWords))
  )
    return proposeContained(pair);

  const overlap = rollingOverlap(pair);
  if (overlap) return overlap;
  if (isTransientFragment(pair))
    return {
      reason: 'transient_fragment',
      merged:
        pair.quality(pair.previous) >= pair.quality(pair.cue) ? pair.previous.text : pair.cue.text,
    };
  if (
    Math.min(pair.previousTokens.length, pair.cueTokens.length) >= pair.options.minOverlapWords &&
    1 -
      distance(pair.previousKey, pair.cueKey) /
        Math.max(pair.previousKey.length, pair.cueKey.length) >=
      pair.options.similarity &&
    (!lexicalChange(pair.previous.text, pair.cue.text) || isTransientAffix(pair))
  )
    return {
      reason: 'near_text',
      merged:
        pair.quality(pair.previous) >= pair.quality(pair.cue) ? pair.previous.text : pair.cue.text,
    };
  return null;
}

function proposeContained(pair: MergePairContext): MergeProposal {
  const longer = pair.previousTokens.length > pair.cueTokens.length ? pair.previous : pair.cue;
  const shorter = longer === pair.previous ? pair.cue : pair.previous;
  const longTokens = longer === pair.previous ? pair.previousTokens : pair.cueTokens;
  const shortWords = longer === pair.previous ? pair.cueWords : pair.previousWords;
  const match = longTokens.findIndex((_, index) =>
    shortWords.every((word, offset) => longTokens[index + offset]?.word === word),
  );
  const extra = [...longTokens.slice(0, match), ...longTokens.slice(match + shortWords.length)];
  const prefix = longer.text.slice(0, longTokens[match]!.start);
  const prefixSupported =
    !prefix ||
    (extra.length === 1
      ? isKnownEnglishWord(extra[0]!.word)
      : !/[.!?]/.test(prefix) && pair.quality(longer) >= pair.quality(shorter) * 0.5);
  const supported =
    (longer.confidence ?? 0) >= 0.8 &&
    (longer.confidence ?? 0) >= (shorter.confidence ?? 0) - 0.01 &&
    prefixSupported;
  return {
    reason: 'contained_text',
    merged: supported
      ? longer.text
      : pair.quality(pair.previous) >= pair.quality(pair.cue)
        ? pair.previous.text
        : pair.cue.text,
  };
}

function rollingOverlap(pair: MergePairContext): MergeProposal | null {
  for (
    let size = Math.min(pair.previousTokens.length, pair.cueTokens.length);
    size >= pair.options.minOverlapWords;
    size--
  ) {
    if (size / Math.min(pair.previousTokens.length, pair.cueTokens.length) < 0.5) break;
    if (pair.previousWords.slice(-size).every((word, index) => word === pair.cueWords[index]))
      return {
        reason: 'rolling_overlap',
        merged:
          pair.previous.text.slice(
            0,
            pair.previousTokens[pair.previousTokens.length - size]!.start,
          ) + pair.cue.text,
      };
  }
  return null;
}

function isTransientAffix(pair: MergePairContext): boolean {
  let prefix = 0;
  let suffix = 0;
  while (
    prefix < Math.min(pair.previousTokens.length, pair.cueTokens.length) &&
    pair.previousWords[prefix] === pair.cueWords[prefix]
  )
    prefix++;
  while (
    suffix < Math.min(pair.previousTokens.length, pair.cueTokens.length) &&
    pair.previousWords[pair.previousTokens.length - 1 - suffix] ===
      pair.cueWords[pair.cueTokens.length - 1 - suffix]
  )
    suffix++;
  return (
    Math.min(pair.previous.endMs - pair.previous.startMs, pair.cue.endMs - pair.cue.startMs) <=
      500 &&
    Math.max(prefix, suffix) >= pair.options.minOverlapWords &&
    Math.max(prefix, suffix) / Math.max(pair.previousTokens.length, pair.cueTokens.length) >= 0.8
  );
}

function isTransientFragment(pair: MergePairContext): boolean {
  let suffix = 0;
  while (
    suffix < Math.min(pair.previousTokens.length, pair.cueTokens.length) &&
    pair.previousWords[pair.previousTokens.length - 1 - suffix] ===
      pair.cueWords[pair.cueTokens.length - 1 - suffix]
  )
    suffix++;
  const common = Math.min(pair.previousTokens.length, pair.cueTokens.length);
  const prefixA = pair.previousWords.slice(0, pair.previousTokens.length - suffix).join('');
  const prefixB = pair.cueWords.slice(0, pair.cueTokens.length - suffix).join('');
  const compoundFragment =
    /\d/.test(prefixA) &&
    /\d/.test(prefixB) &&
    (prefixA.includes(prefixB) || prefixB.includes(prefixA)) &&
    (pair.previousWords
      .slice(0, pair.previousTokens.length - suffix)
      .some((word) => /\d+[a-z]+[a-z]{3}/.test(word)) ||
      pair.cueWords
        .slice(0, pair.cueTokens.length - suffix)
        .some((word) => /\d+[a-z]+[a-z]{3}/.test(word)));
  return (
    common >= 6 &&
    suffix >= 4 &&
    suffix / common >= 0.6 &&
    Math.min(pair.quality(pair.previous), pair.quality(pair.cue)) <= 500 &&
    Math.max(pair.quality(pair.previous), pair.quality(pair.cue)) >= 750 &&
    (!lexicalChange(pair.previous.text, pair.cue.text) || compoundFragment)
  );
}

export function mergePass(
  input: SubtitleCue[],
  options: SubtitleDeduplicationOptions,
  support: WeakMap<SubtitleCue, number>,
): { cues: SubtitleCue[]; changes: SubtitleMergeEvidence[] } {
  const cues: SubtitleCue[] = [];
  const changes: SubtitleMergeEvidence[] = [];
  const quality = (cue: SubtitleCue) =>
    support.get(cue) ?? (cue.endMs - cue.startMs) * (cue.confidence ?? 0.5);
  for (const original of input) {
    const cue = { ...original };
    support.set(cue, quality(original));
    const previous = cues.at(-1);
    if (
      !previous ||
      cue.startMs - previous.endMs > options.maxGapMs ||
      cue.startMs < previous.startMs
    ) {
      cues.push(cue);
      continue;
    }
    const proposal = proposeMerge(previous, cue, options, quality);
    if (!proposal) {
      cues.push(cue);
      continue;
    }
    const { reason, merged } = proposal;
    const representative =
      merged === cue.text && (merged !== previous.text || quality(cue) >= quality(previous))
        ? cue
        : previous;
    const translation =
      reason === 'rolling_overlap'
        ? joinRollingTranslation(previous.translation, cue.translation)
        : representative.translation ||
          (representative === cue ? previous.translation : cue.translation);
    changes.push({
      reason,
      startMs: previous.startMs,
      endMs: Math.max(previous.endMs, cue.endMs),
      before: [previous.text, cue.text],
      after: merged,
      translationsBefore: [previous.translation, cue.translation],
      translationAfter: translation,
      inputs: [{ ...previous }, { ...cue }],
    });
    support.set(
      previous,
      reason === 'rolling_overlap'
        ? Math.max(quality(previous), quality(cue))
        : quality(representative),
    );
    previous.text = merged;
    previous.endMs = Math.max(previous.endMs, cue.endMs);
    previous.translation = translation;
    previous.confidence =
      previous.confidence === null || cue.confidence === null
        ? null
        : Math.min(previous.confidence, cue.confidence);
  }
  return { cues, changes };
}

function joinRollingTranslation(a: string, b: string): string {
  if (!a || b.includes(a)) return b;
  if (!b || a.includes(b)) return a;
  for (let size = Math.min(a.length, b.length); size > 0; size--) {
    if (a.slice(-size) === b.slice(0, size)) return a + b.slice(size);
  }
  return a + b;
}
