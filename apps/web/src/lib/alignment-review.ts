import type { AlignmentReview, Segment } from '@listening/contracts';

type ReviewTiming = Pick<
  Segment,
  'timeStartMs' | 'timeEndMs' | 'alignmentStatus' | 'excludedFromExercises' | 'metadata'
>;

/** Same issue labels in overview and the focused audio repair workflow. */
export function alignmentIssue(segment: ReviewTiming, durationMs: number | null): string | null {
  if (segment.metadata || segment.excludedFromExercises) return null;
  const { timeStartMs: start, timeEndMs: end } = segment;
  if (start == null && end == null) return '缺少开始和结束时间';
  if (start == null) return '缺少开始时间';
  if (end == null) return '缺少结束时间';
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
    return '结束时间必须晚于开始时间';
  if (durationMs != null && (start >= durationMs || end > durationMs))
    return '时间范围超出音频长度';
  if (!['aligned', 'manual'].includes(segment.alignmentStatus)) return '时间范围待试听确认';
  return null;
}

/** A listening window around the sentence, never a saved sentence boundary. */
export function alignmentContextRange(
  segments: readonly { startMs: number | null; endMs: number | null }[],
  index: number,
  durationMs: number | null,
): { startMs: number; endMs: number } | undefined {
  if (index < 0 || !durationMs || durationMs <= 0 || !segments[index]) return undefined;
  const current = segments[index]!;
  const previous = segments[index - 1];
  const next = segments[index + 1];
  const anchor = Math.max(
    0,
    Math.min(
      current.startMs ?? previous?.endMs ?? Math.max(0, (next?.startMs ?? 10_000) - 10_000),
      durationMs - 1,
    ),
  );
  const end =
    current.endMs != null && current.endMs > anchor
      ? current.endMs
      : next?.startMs != null && next.startMs > anchor
        ? next.startMs
        : anchor + 20_000;
  return { startMs: Math.max(0, anchor - 2000), endMs: Math.min(durationMs, end + 2000) };
}

/** Readable reasons behind the aligner's "listen closely" suggestion; null when not suggested.
 * The suggestion is advice for the learner, never a confirmation or an accuracy score. */
export function listeningReviewNotes(review: AlignmentReview | undefined): string[] | null {
  if (!review?.needsListeningReview) return null;
  const notes = review.reasons.flatMap((reason) => {
    if (reason === 'speech_onset_precedes_ctc') return ['语音起音可能早于句首'];
    if (reason === 'dtw_cross_check_unavailable') return ['备用对齐无法核对'];
    const disagreement = /^dtw_disagreement_ms:(\d+)$/.exec(reason);
    return disagreement ? [`与备用对齐相差 ${disagreement[1]} 毫秒`] : [];
  });
  return notes.length ? [...new Set(notes)] : ['句首或句尾的边界把握较低'];
}
