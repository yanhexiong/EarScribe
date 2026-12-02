import type { Blank, BlankOutcome, BlankResponseState } from '@listening/contracts';
import { gradeAnswer } from './grading.js';

/** Grade one immutable submission without mutating session or history state. */
export function buildDictationOutcomes(
  blanks: readonly Blank[],
  answersByBlank: Record<string, string>,
  skipped: ReadonlySet<string>,
): BlankOutcome[] {
  return blanks.map((blank) => {
    const answer = answersByBlank[blank.id] ?? '';
    const stateForResponse: BlankResponseState = skipped.has(blank.id)
      ? 'skipped'
      : answer.trim() === ''
        ? 'empty'
        : 'answered';
    const correct =
      stateForResponse === 'answered' &&
      gradeAnswer(answer, blank.answer, blank.acceptedAnswers).isCorrect;
    return {
      blankId: blank.id,
      answer,
      state: stateForResponse,
      expectedAnswer: blank.answer,
      isCorrect: correct,
    };
  });
}
