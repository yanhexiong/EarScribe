import { normalizeAnswer } from './text-normalization.js';

export interface GradeAnswerResult {
  isCorrect: boolean;
  normalizedInput: string;
  normalizedAcceptedAnswers: string[];
}

/** Exact grading only: no partial credit, fuzzy spelling, synonym, or hint behavior. */
export function gradeAnswer(
  input: string,
  canonicalAnswer: string,
  acceptedVariants: readonly string[] = [],
): GradeAnswerResult {
  const normalizedInput = normalizeAnswer(input);
  const normalizedAcceptedAnswers = [
    ...new Set([canonicalAnswer, ...acceptedVariants].map(normalizeAnswer)),
  ];
  return {
    isCorrect: normalizedAcceptedAnswers.includes(normalizedInput),
    normalizedInput,
    normalizedAcceptedAnswers,
  };
}
