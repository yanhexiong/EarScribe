import { describe, expect, it } from 'vitest';
import { mergeTranscriptionChunks, type TranscribedChunk } from './merge-transcriptions.js';
import { planTranscriptionChunks } from './transcription-chunks.js';

function pair(left: string, right: string): TranscribedChunk[] {
  return planTranscriptionChunks({ startMs: 0, endMs: 160_000 }).map((chunk, index) => ({
    chunk,
    result: {
      text: index ? right : left,
      words: [],
      segments: [],
      hasWordTimestamps: false,
      model: 'fixture',
      usage: null,
    },
  }));
}

describe('joining overlapping ASR responses', () => {
  it('restores a sentence split at a clip edge and uses punctuation from the continuing clip', () => {
    const result = mergeTranscriptionChunks(
      pair(
        'We discussed the price of storage because the new optical discs are getting.',
        'Because the new optical discs are getting cheaper every year. That is useful.',
      ),
    );
    expect(result.text).toBe(
      'We discussed the price of storage because the new optical discs are getting cheaper every year. That is useful.',
    );
    expect(result.mergedBoundaries).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(result.text).not.toContain('\n');
  });

  it('uses a shared phrase despite a mistranscribed trailing word in the earlier clip', () => {
    const result = mergeTranscriptionChunks(
      pair(
        'Today we consider how the new storage systems will work with blue.',
        'How the new storage systems will work with Blu-ray is our next topic.',
      ),
    );
    expect(result.text).toBe(
      'Today we consider how the new storage systems will work with Blu-ray is our next topic.',
    );
    expect(result.mergedBoundaries).toBe(1);
  });

  it('retains legitimate repetition within speech and does not deduplicate disjoint audio', () => {
    const chunks = pair(
      'It is very very important to keep the original timing.',
      'Very very important to keep the original timing. Yes, yes.',
    );
    expect(mergeTranscriptionChunks(chunks).text).toBe(
      'It is very very important to keep the original timing. Yes, yes.',
    );
    chunks[1]!.chunk.startMs = chunks[0]!.chunk.endMs;
    const separate = mergeTranscriptionChunks(chunks);
    expect(separate.text).toBe(chunks[0]!.result.text + ' ' + chunks[1]!.result.text);
    expect(separate.mergedBoundaries).toBe(0);
  });

  it('keeps both readings and flags the exact boundary when overlap cannot be established', () => {
    const result = mergeTranscriptionChunks(
      pair('We chose a different plan.', 'A completely unrelated transcript follows.'),
    );
    expect(result.text).toBe(
      'We chose a different plan. A completely unrelated transcript follows.',
    );
    expect(result.warnings[0]).toContain('105.0–115.0');
    expect(result.mergedBoundaries).toBe(0);
  });

  it('does not join on one coincidental word', () => {
    const result = mergeTranscriptionChunks(
      pair('The answer is yes.', 'Yes, this is a new sentence.'),
    );
    expect(result.text).toBe('The answer is yes. Yes, this is a new sentence.');
    expect(result.warnings).toHaveLength(1);
  });

  it('does not discard distinct content after a coincidental repeated phrase', () => {
    const left = 'We will take a break now. These fruits are very expensive.';
    const right = 'We will take a break now. But the chairs are cheaper.';
    const result = mergeTranscriptionChunks(pair(left, right));
    expect(result.text).toBe(left + ' ' + right);
    expect(result.warnings).toHaveLength(1);
  });

  it('keeps one copy of overlapping word timestamps on the original timeline', () => {
    const chunks = pair('Some shared words are used here.', 'Shared words are used here. End.');
    chunks[0]!.result.words = [
      { word: 'before', startMs: 108000, endMs: 109000, confidence: 1 },
      { word: 'after', startMs: 111000, endMs: 112000, confidence: 1 },
    ];
    chunks[1]!.result.words = [
      { word: 'before', startMs: 3000, endMs: 4000, confidence: 1 },
      { word: 'after', startMs: 6000, endMs: 7000, confidence: 1 },
    ];
    const result = mergeTranscriptionChunks(chunks);
    expect(result.words.map(({ word, startMs, endMs }) => ({ word, startMs, endMs }))).toEqual([
      { word: 'before', startMs: 108000, endMs: 109000 },
      { word: 'after', startMs: 111000, endMs: 112000 },
    ]);
  });
});
