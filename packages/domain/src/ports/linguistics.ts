import type { PartOfSpeech } from '@listening/contracts';

export interface LinguisticAnalyzerInput {
  contextText: string;
  targetStartOffset: number;
  targetEndOffset: number;
  expectedAnswer: string;
  submittedAnswer: string;
  partOfSpeechHint?: PartOfSpeech;
}

export interface TargetEvidenceRequest {
  blankId: string;
  contextText: string;
  targetStartOffset: number;
  targetEndOffset: number;
  expectedAnswer: string;
  partOfSpeechHint?: PartOfSpeech;
}

export type LinguisticTargetInput = Omit<TargetEvidenceRequest, 'blankId'>;

export interface TargetLinguisticEvidence {
  expectedTokens: string[];
  partOfSpeech: PartOfSpeech;
  posEvidence: string[];
  lemma: string | null;
  expectedNounSingular: string | null;
  expectedVerbInfinitive: string | null;
  expectedAdjectiveBase: string | null;
  expectedLooksLikeKnownWord: boolean | null;
}

export interface AnswerLinguisticEvidence {
  submittedTokens: string[];
  changes: TokenChange[];
  submittedLooksLikeKnownWord: boolean | null;
  editDistance: number | null;
}

export interface TargetEvidenceSource {
  getMany(
    requests: readonly TargetEvidenceRequest[],
  ): ReadonlyMap<string, TargetLinguisticEvidence>;
}

export interface TokenChange {
  kind: 'added' | 'removed';
  words: string[];
}

/** Evidence from interchangeable NLP libraries; the application applies policy. */
export interface LinguisticEvidence {
  expectedTokens: string[];
  submittedTokens: string[];
  changes: TokenChange[];
  partOfSpeech: PartOfSpeech;
  posEvidence: string[];
  lemma: string | null;
  expectedNounSingular: string | null;
  expectedVerbInfinitive: string | null;
  expectedAdjectiveBase: string | null;
  submittedLooksLikeKnownWord: boolean | null;
  expectedLooksLikeKnownWord: boolean | null;
  editDistance: number | null;
}

export interface LinguisticAnalyzerPort {
  inspectTarget?(input: LinguisticTargetInput): TargetLinguisticEvidence;
  compareAnswer?(
    target: TargetLinguisticEvidence,
    submittedAnswer: string,
  ): AnswerLinguisticEvidence;
  inspect(input: LinguisticAnalyzerInput): LinguisticEvidence;
}
