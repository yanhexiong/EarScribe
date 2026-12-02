import { describe, expect, it } from 'vitest';
import type { ClozeReadinessSegment } from '@listening/contracts';
import { transcriptReviewSummary } from './transcript-review';

const audio = { mediaId: 'audio', durationMs: 10_000 };
const cue: ClozeReadinessSegment = {
  id: 'one',
  text: 'We are listening.',
  timeStartMs: 0,
  timeEndMs: 3000,
  alignmentStatus: 'manual',
  excludedFromExercises: false,
};

describe('transcript review progress', () => {
  it('counts a sentence with empty text, missing timing and unconfirmed status only once', () => {
    const result = transcriptReviewSummary(audio, [
      { ...cue, text: '', timeEndMs: null, alignmentStatus: 'needs_review' },
    ]);
    expect(result.invalid).toHaveLength(1);
    expect(result.pending).toHaveLength(0);
    expect(result.invalid[0]?.messages).toEqual(['正文片段不能为空。', '缺少结束时间']);
    expect(result.blockingIssues).toHaveLength(2);
  });

  it('separates valid candidates requiring listening from errors blocking completion', () => {
    const result = transcriptReviewSummary(audio, [{ ...cue, alignmentStatus: 'needs_review' }]);
    expect(result.pending).toHaveLength(1);
    expect(result.invalid).toHaveLength(0);
    expect(result.blockingIssues).toEqual([]);
    expect(result.confirmedCount).toBe(0);
  });

  it('keeps overlap in the repair queue, including manually positioned ranges', () => {
    const result = transcriptReviewSummary(audio, [
      cue,
      { ...cue, id: 'two', timeStartMs: 2000, timeEndMs: 5000 },
    ]);
    expect(result.invalid.map((sentence) => sentence.id)).toEqual(['two']);
    expect(result.invalid[0]?.messages[0]).toContain('互不重叠');
    expect(result.confirmedCount).toBe(1);
  });

  it('separates missing media from sentence counts and excludes metadata and skipped content', () => {
    const result = transcriptReviewSummary({ mediaId: null, durationMs: null }, [
      cue,
      { ...cue, id: 'metadata', metadata: {}, timeEndMs: null },
      { ...cue, id: 'excluded', excludedFromExercises: true, timeEndMs: null },
    ]);
    expect(result.prerequisites).toHaveLength(1);
    expect(result.sentences).toHaveLength(1);
    expect(result.invalid).toHaveLength(0);
  });
});
