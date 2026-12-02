import {
  clozeReadinessIssues,
  type ClozeReadinessMaterial,
  type ClozeReadinessSegment,
} from '@listening/contracts';
import { alignmentIssue } from './alignment-review';

/** Geometry blocks completion; valid ranges can be explicitly confirmed together. */
export function transcriptReviewSummary(
  material: ClozeReadinessMaterial,
  segments: readonly ClozeReadinessSegment[],
) {
  const blockingIssues = clozeReadinessIssues(
    material,
    segments.map((segment) => ({ ...segment, alignmentStatus: 'manual' })),
  );
  const sentences = segments.flatMap((segment, index) => {
    if (segment.metadata || segment.excludedFromExercises) return [];
    const messages = blockingIssues
      .filter((issue) => issue.segmentId === segment.id)
      .map((issue) => {
        if (issue.message.includes('完整、有效')) {
          return (
            alignmentIssue(
              { ...segment, metadata: undefined, alignmentStatus: 'manual' },
              material.durationMs,
            ) ?? issue.message
          );
        }
        return issue.message;
      });
    const state = messages.length
      ? 'invalid'
      : ['manual', 'aligned'].includes(segment.alignmentStatus)
        ? 'confirmed'
        : 'pending';
    if (state === 'pending') messages.push('时间范围待试听确认');
    return [{ id: segment.id, number: index + 1, text: segment.text, state, messages }];
  });
  return {
    blockingIssues,
    prerequisites: blockingIssues.filter((issue) => !issue.segmentId),
    sentences,
    invalid: sentences.filter((sentence) => sentence.state === 'invalid'),
    pending: sentences.filter((sentence) => sentence.state === 'pending'),
    confirmedCount: sentences.filter((sentence) => sentence.state === 'confirmed').length,
  };
}

export type TranscriptReviewSummary = ReturnType<typeof transcriptReviewSummary>;
