import { diffArrays } from 'diff';
import type { SpeechTranscriptionResult } from '@listening/providers';
import type { TranscriptionChunk } from './transcription-chunks.js';

export interface TranscribedChunk {
  chunk: TranscriptionChunk;
  result: SpeechTranscriptionResult;
}

function tokens(text: string) {
  return [...new Intl.Segmenter('en', { granularity: 'word' }).segment(text)]
    .filter((part) => part.isWordLike)
    .map((part) => ({
      value: part.segment.normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'"),
      start: part.index,
    }));
}

/** Find a seam inside shared speech, away from either clip's truncated edge.
 * JsDiff supplies Myers sequence alignment; punctuation and case are not anchors.
 */
function sharedSeam(left: string, right: string, overlapMs: number) {
  // Only inspect the physical overlap's plausible speech window, never the whole recording.
  const limit = Math.min(96, Math.ceil((overlapMs / 1000) * 6) + 8);
  const a = tokens(left).slice(-limit);
  const b = tokens(right).slice(0, limit);
  let ai = 0;
  let bi = 0;
  let best: { left: number; right: number; count: number } | undefined;
  for (const part of diffArrays(
    a.map((token) => token.value),
    b.map((token) => token.value),
  )) {
    const count = part.value.length;
    if (!part.added && !part.removed && count >= 4) {
      // A common phrase far from the left tail or right beginning is not boundary evidence.
      if (a.length - ai - count <= 2 && bi <= 2 && (!best || count > best.count)) {
        const middle = Math.floor(count / 2);
        best = { left: a[ai + middle]!.start, right: b[bi + middle]!.start, count };
      }
    }
    if (!part.added) ai += count;
    if (!part.removed) bi += count;
  }
  return best;
}

export function mergeTranscriptionChunks(chunks: readonly TranscribedChunk[]) {
  let text = '';
  const words: SpeechTranscriptionResult['words'] = [];
  const segments: SpeechTranscriptionResult['segments'] = [];
  const warnings: string[] = [];
  let mergedBoundaries = 0;
  for (let index = 0; index < chunks.length; index++) {
    const { chunk, result } = chunks[index]!;
    const current = result.text.trim();
    const previous = chunks[index - 1]?.chunk;
    const overlapMs = previous ? previous.endMs - chunk.startMs : 0;
    if (!text) text = current;
    else if (overlapMs > 0 && current) {
      const seam = sharedSeam(text, current, overlapMs);
      if (seam) {
        // Use the following clip for the shared suffix: it contains the sentence's continuation.
        text = text.slice(0, seam.left).trimEnd() + ' ' + current.slice(seam.right).trimStart();
        mergedBoundaries++;
      } else {
        text += ' ' + current;
        warnings.push(
          `第 ${index}、${index + 1} 个音频块在 ${(chunk.startMs / 1000).toFixed(1)}–${(previous!.endMs / 1000).toFixed(1)} 秒的重叠文字无法可靠合并，请试听校对该处；已保留两侧文字。`,
        );
      }
    } else if (current) text += ' ' + current;

    // Timestamps remain on the original timeline. Context words belong to exactly one core.
    const owns = (startMs: number, endMs: number) => {
      const middle = chunk.startMs + (startMs + endMs) / 2;
      return (
        Number.isFinite(middle) &&
        startMs >= 0 &&
        endMs > startMs &&
        endMs <= chunk.endMs - chunk.startMs &&
        middle >= chunk.coreStartMs &&
        middle < chunk.coreEndMs
      );
    };
    words.push(
      ...result.words
        .filter((word) => owns(word.startMs, word.endMs))
        .map((word) => ({
          ...word,
          startMs: word.startMs + chunk.startMs,
          endMs: word.endMs + chunk.startMs,
        })),
    );
    segments.push(
      ...result.segments
        .filter((segment) => owns(segment.startMs, segment.endMs))
        .map((segment) => ({
          ...segment,
          startMs: segment.startMs + chunk.startMs,
          endMs: segment.endMs + chunk.startMs,
        })),
    );
  }
  return { text, words, segments, warnings, mergedBoundaries };
}
