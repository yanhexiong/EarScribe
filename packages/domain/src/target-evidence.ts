import type { Blank, Segment } from '@listening/contracts';
import type { TargetEvidenceRequest } from './ports/linguistics.js';

export function targetEvidenceRequest(blank: Blank, segment: Segment): TargetEvidenceRequest {
  return {
    blankId: blank.id,
    contextText: segment.text,
    targetStartOffset: blank.startOffset,
    targetEndOffset: blank.endOffset,
    expectedAnswer: blank.answer,
    partOfSpeechHint: blank.partOfSpeechHint,
  };
}
