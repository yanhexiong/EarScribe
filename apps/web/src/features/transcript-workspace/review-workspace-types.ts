import type { ClozeSelection, Segment } from '@listening/contracts';

export interface EditableTranscriptSegment {
  id: string;
  text: string;
  startMs: number | null;
  endMs: number | null;
  excluded: boolean;
  source: Segment;
  mergedSourceIds?: string[];
  timingCleared?: boolean;
  originSegmentId?: string;
  splitAtOffset?: number;
  translationDraft?: string;
  translationNeedsReview?: boolean;
}

export interface EditableTranscriptBlank {
  segmentId: string;
  startOffset: number;
  endOffset: number;
  answer: string;
  acceptedAnswers: string[];
  /** Why the evidence selector picked this blank; shown to the author, saved only via the server copy. */
  selection?: ClozeSelection;
}
