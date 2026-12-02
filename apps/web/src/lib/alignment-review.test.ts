import { describe, expect, it } from 'vitest';
import { alignmentContextRange, alignmentIssue, listeningReviewNotes } from './alignment-review';

const timed = {
  timeStartMs: 2000,
  timeEndMs: 4000,
  alignmentStatus: 'manual' as const,
  excludedFromExercises: false,
};
describe('audio repair diagnostics', () => {
  it('distinguishes a missing boundary, invalid range, and unconfirmed candidate', () => {
    expect(alignmentIssue({ ...timed, timeEndMs: null }, 8000)).toBe('缺少结束时间');
    expect(alignmentIssue({ ...timed, timeStartMs: null }, 8000)).toBe('缺少开始时间');
    expect(alignmentIssue({ ...timed, timeStartMs: null, timeEndMs: null }, 8000)).toBe(
      '缺少开始和结束时间',
    );
    expect(alignmentIssue({ ...timed, timeEndMs: 1000 }, 8000)).toBe('结束时间必须晚于开始时间');
    expect(alignmentIssue({ ...timed, timeEndMs: 9000 }, 8000)).toBe('时间范围超出音频长度');
    expect(alignmentIssue({ ...timed, alignmentStatus: 'needs_review' }, 8000)).toBe(
      '时间范围待试听确认',
    );
    expect(alignmentIssue(timed, 8000)).toBeNull();
    expect(
      alignmentIssue({ ...timed, timeEndMs: null, excludedFromExercises: true }, 8000),
    ).toBeNull();
  });

  it('uses neighbouring timestamps only for audition without filling a missing end', () => {
    const cues = [
      { startMs: 0, endMs: 125760 },
      { startMs: 125760, endMs: null },
      { startMs: 131924, endMs: 140000 },
    ];
    expect(alignmentContextRange(cues, 1, 524112)).toEqual({ startMs: 123760, endMs: 133924 });
    expect(cues[1]!.endMs).toBeNull();
  });

  it('bounds context playback at the beginning and end of the actual audio', () => {
    expect(alignmentContextRange([{ startMs: null, endMs: null }], 0, 8000)).toEqual({
      startMs: 0,
      endMs: 8000,
    });
    expect(alignmentContextRange([{ startMs: 7000, endMs: null }], 0, 8000)).toEqual({
      startMs: 5000,
      endMs: 8000,
    });
    expect(alignmentContextRange([], -1, 8000)).toBeUndefined();
    expect(alignmentContextRange([{ startMs: 0, endMs: null }], 0, null)).toBeUndefined();
  });
});

describe('listening review notes', () => {
  const review = { engine: 'wav2vec2-base', confidence: 0.0001, needsListeningReview: true };
  it('explains known reasons and falls back to a boundary note', () => {
    expect(
      listeningReviewNotes({
        ...review,
        reasons: [
          'english_ctc_standard',
          'listening_review_recommended',
          'speech_onset_precedes_ctc',
          'dtw_disagreement_ms:640',
        ],
      }),
    ).toEqual(['语音起音可能早于句首', '与备用对齐相差 640 毫秒']);
    expect(listeningReviewNotes({ ...review, reasons: ['listening_review_recommended'] })).toEqual([
      '句首或句尾的边界把握较低',
    ]);
  });

  it('shows nothing when the aligner did not suggest listening', () => {
    expect(listeningReviewNotes(undefined)).toBeNull();
    expect(
      listeningReviewNotes({
        ...review,
        needsListeningReview: false,
        reasons: ['dtw_disagreement_ms:10'],
      }),
    ).toBeNull();
  });
});
