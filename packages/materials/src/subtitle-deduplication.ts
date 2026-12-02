import type { SubtitleCue } from './subtitle-cues.js';
import { mergePass } from './subtitle-deduplication-merge.js';

export interface SubtitleDeduplicationOptions {
  maxGapMs: number;
  similarity: number;
  minOverlapWords: number;
}

export const subtitleDeduplicationDefaults: SubtitleDeduplicationOptions = {
  maxGapMs: 750,
  similarity: 0.8,
  minOverlapWords: 4,
};

export interface SubtitleMergeEvidence {
  reason: 'same_text' | 'near_text' | 'contained_text' | 'rolling_overlap' | 'transient_fragment';
  startMs: number;
  endMs: number;
  before: string[];
  after: string;
  translationsBefore: string[];
  translationAfter: string;
  inputs: SubtitleCue[];
}

/** Revisit newly exposed neighbors; each successful pass strictly reduces cue count. */
export function deduplicateSubtitleCues(
  input: SubtitleCue[],
  options = subtitleDeduplicationDefaults,
) {
  const support = new WeakMap<SubtitleCue, number>();
  const changes: SubtitleMergeEvidence[] = [];
  let cues = input;
  while (true) {
    const result = mergePass(cues, options, support);
    changes.push(...result.changes);
    if (result.cues.length === cues.length) return { cues: result.cues, changes };
    cues = result.cues;
  }
}
