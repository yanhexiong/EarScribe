import type {
  AnalysisLabel,
  Blank,
  BlankResponseState,
  ErrorFormTag,
  PartOfSpeech,
  Segment,
} from '@listening/contracts';
import { normalizeAnswer, normalizeLexicalKey } from './text-normalization.js';
import type {
  AnswerLinguisticEvidence,
  LinguisticAnalyzerPort,
  LinguisticEvidence,
  TargetLinguisticEvidence,
} from './ports/linguistics.js';

export interface ErrorFormAnalysis {
  lexicalKey: string;
  formLabels: AnalysisLabel<ErrorFormTag>[];
  evidence: string[];
}

const expectedOpportunityTags = [
  'noun_plural_omission',
  'verb_inflection_difference',
] as const satisfies readonly ErrorFormTag[];

export type ExpectedOpportunityTag = (typeof expectedOpportunityTags)[number];

export interface ExpectedOpportunity {
  tag: ExpectedOpportunityTag;
  lexicalKey: string;
}

export function isExpectedOpportunityTag(tag: string): tag is ExpectedOpportunityTag {
  return expectedOpportunityTags.some((candidate) => candidate === tag);
}

export function analyzeErrorForm(
  input: {
    expectedAnswer: string;
    actualAnswer: string;
    responseState: BlankResponseState;
    blank: Blank;
    segment: Segment;
  },
  analyzer: LinguisticAnalyzerPort,
  targetEvidence?: TargetLinguisticEvidence,
): ErrorFormAnalysis {
  const { expectedAnswer, actualAnswer, responseState, blank, segment } = input;
  if (responseState !== 'answered' || normalizeAnswer(actualAnswer) === '') {
    return {
      lexicalKey: lexicalKeyFor(blank, expectedAnswer, null),
      formLabels: [
        label('unanswered', 'confirmed', 1, [
          responseState === 'skipped'
            ? 'The blank was explicitly skipped.'
            : 'The submitted answer was empty.',
        ]),
      ],
      evidence: [responseState === 'skipped' ? 'skipped' : 'empty'],
    };
  }

  const evidence = targetEvidence
    ? combineTargetAndAnswer(targetEvidence, analyzer, actualAnswer, {
        contextText: segment.text,
        targetStartOffset: blank.startOffset,
        targetEndOffset: blank.endOffset,
        expectedAnswer,
        partOfSpeechHint: blank.partOfSpeechHint,
      })
    : analyzer.inspect({
        contextText: segment.text,
        targetStartOffset: blank.startOffset,
        targetEndOffset: blank.endOffset,
        expectedAnswer,
        submittedAnswer: actualAnswer,
        partOfSpeechHint: blank.partOfSpeechHint,
      });
  const lexicalKey = lexicalKeyFor(blank, expectedAnswer, evidence);
  const normalizedExpected = normalizeAnswer(expectedAnswer);
  const normalizedActual = normalizeAnswer(actualAnswer);
  if (normalizedExpected === normalizedActual) return { lexicalKey, formLabels: [], evidence: [] };

  if (evidence.expectedTokens.length > 1) {
    const removed = evidence.changes.some((change) => change.kind === 'removed');
    const added = evidence.changes.some((change) => change.kind === 'added');
    const formLabels: AnalysisLabel<ErrorFormTag>[] = [
      label('phrase_partial_mismatch', 'suggested', 0.9, [
        'Library word-diff found a phrase mismatch.',
      ]),
    ];
    if (removed) {
      formLabels.push(
        label('phrase_omission', 'suggested', 0.9, [
          'Expected phrase tokens are absent from the submitted phrase.',
        ]),
      );
    }
    return {
      lexicalKey,
      formLabels,
      evidence: evidence.changes.map((change) => `${change.kind}:${change.words.join(' ')}`),
    };
  }

  return classifySingleTokenError(
    blank,
    evidence,
    lexicalKey,
    normalizedExpected,
    normalizedActual,
  );
}

function classifySingleTokenError(
  blank: Blank,
  evidence: LinguisticEvidence,
  lexicalKey: string,
  normalizedExpected: string,
  normalizedActual: string,
): ErrorFormAnalysis {
  const partOfSpeech = effectivePartOfSpeech(blank, evidence);
  const expectedBase = normalizedExpected;
  const submitted = normalizedActual;
  const nounSingular =
    evidence.expectedNounSingular === null ? null : normalizeAnswer(evidence.expectedNounSingular);
  const verbInfinitive =
    evidence.expectedVerbInfinitive === null
      ? null
      : normalizeAnswer(evidence.expectedVerbInfinitive);
  const adjectiveBase =
    evidence.expectedAdjectiveBase === null
      ? null
      : normalizeAnswer(evidence.expectedAdjectiveBase);
  const nounRelation = nounSingular !== null && nounSingular !== expectedBase;
  const verbRelation = verbInfinitive !== null && verbInfinitive !== expectedBase;
  const adjectiveRelation = adjectiveBase !== null && adjectiveBase !== expectedBase;

  if (partOfSpeech === 'noun' && nounRelation && submitted === nounSingular) {
    return {
      lexicalKey: blank.targetLemma ? normalizeLexicalKey(blank.targetLemma) : nounSingular,
      formLabels: [
        label('noun_plural_omission', 'suggested', 0.9, [
          'compromise identified a noun singular form matching the submitted token.',
        ]),
      ],
      evidence: ['noun-singular-form-match', ...evidence.posEvidence],
    };
  }
  if (partOfSpeech === 'verb' && verbRelation && submitted === verbInfinitive) {
    return {
      lexicalKey: blank.targetLemma ? normalizeLexicalKey(blank.targetLemma) : verbInfinitive,
      formLabels: [
        label('verb_inflection_difference', 'suggested', 0.9, [
          'compromise identified the verb infinitive matching the submitted token.',
        ]),
      ],
      evidence: ['verb-infinitive-match', ...evidence.posEvidence],
    };
  }

  const matchesSomeInflection =
    (nounRelation && submitted === nounSingular) ||
    (verbRelation && submitted === verbInfinitive) ||
    (adjectiveRelation && submitted === adjectiveBase);
  if (matchesSomeInflection && partOfSpeech === 'unknown') {
    return {
      lexicalKey,
      formLabels: [
        label('undetermined', 'suggested', 0.4, [
          'A library-derived base form matches, but context does not establish the part of speech.',
        ]),
      ],
      evidence: ['inflection-candidate', ...evidence.posEvidence],
    };
  }
  if (matchesSomeInflection && partOfSpeech !== 'unknown') {
    return {
      lexicalKey,
      formLabels: [
        label('other_inflection_difference', 'suggested', 0.75, [
          'A library-derived base form matches outside noun plural or verb infinitive classification.',
        ]),
      ],
      evidence: ['other-inflection-candidate', ...evidence.posEvidence],
    };
  }

  const spellingDistanceCandidate =
    evidence.editDistance === 1 ||
    (evidence.editDistance === 2 && (evidence.expectedTokens[0]?.length ?? 0) >= 6);
  if (
    spellingDistanceCandidate &&
    evidence.expectedLooksLikeKnownWord === true &&
    evidence.submittedLooksLikeKnownWord === false
  ) {
    return {
      lexicalKey,
      formLabels: [
        label('spelling_difference_candidate', 'suggested', 0.65, [
          'Hunspell dictionary rejects the submitted token and a one-edit candidate is present.',
        ]),
      ],
      evidence: ['dictionary-rejected-submission', 'one-edit-spelling-candidate'],
    };
  }

  if (spellingDistanceCandidate && evidence.submittedLooksLikeKnownWord === null) {
    return {
      lexicalKey,
      formLabels: [
        label('undetermined', 'suggested', 0.35, [
          'Edit distance alone cannot establish a spelling error; dictionary evidence is unavailable.',
        ]),
      ],
      evidence: ['one-edit-difference', 'dictionary-evidence-unavailable'],
    };
  }

  if (
    evidence.expectedTokens.length === 1 &&
    evidence.submittedTokens.length === 1 &&
    evidence.submittedLooksLikeKnownWord === true
  ) {
    return {
      lexicalKey,
      formLabels: [
        label('wrong_word', 'suggested', 0.7, [
          'The submitted token is accepted by the dictionary and differs from the target.',
        ]),
      ],
      evidence: ['dictionary-accepted-submission'],
    };
  }

  return {
    lexicalKey,
    formLabels: [
      label('undetermined', 'suggested', 0.45, [
        'Available linguistic evidence does not support a more specific classification.',
      ]),
    ],
    evidence: ['insufficient-linguistic-evidence'],
  };
}

/** Classifies a target opportunity independently of the learner's answer. */
export function classifyExpectedOpportunity(
  blank: Blank,
  segment: Segment,
  analyzer: LinguisticAnalyzerPort,
): ExpectedOpportunity | null {
  const answer = blank.answer;
  const evidence = analyzer.inspect({
    contextText: segment.text,
    targetStartOffset: blank.startOffset,
    targetEndOffset: blank.endOffset,
    expectedAnswer: answer,
    submittedAnswer: answer,
    partOfSpeechHint: blank.partOfSpeechHint,
  });
  return classifyExpectedOpportunityFromTarget(blank, evidence);
}

export function classifyExpectedOpportunityFromTarget(
  blank: Blank,
  evidence: TargetLinguisticEvidence | LinguisticEvidence,
): ExpectedOpportunity | null {
  const tag = expectedOpportunityTagFromTarget(blank, evidence);
  return tag ? { tag, lexicalKey: lexicalKeyForTarget(blank, blank.answer, evidence) } : null;
}

export function expectedOpportunityTagFromTarget(
  blank: Pick<Blank, 'answer'> & { partOfSpeechHint?: Blank['partOfSpeechHint'] },
  evidence: TargetLinguisticEvidence | LinguisticEvidence,
): ExpectedOpportunityTag | null {
  const partOfSpeech =
    blank.partOfSpeechHint === 'unknown' ? evidence.partOfSpeech : blank.partOfSpeechHint;
  const normalizedAnswer = normalizeAnswer(blank.answer);
  if (
    partOfSpeech === 'noun' &&
    evidence.expectedNounSingular !== null &&
    normalizeAnswer(evidence.expectedNounSingular) !== normalizedAnswer
  )
    return 'noun_plural_omission';
  if (
    partOfSpeech === 'verb' &&
    evidence.expectedVerbInfinitive !== null &&
    normalizeAnswer(evidence.expectedVerbInfinitive) !== normalizedAnswer
  )
    return 'verb_inflection_difference';
  return null;
}

function combineTargetAndAnswer(
  target: TargetLinguisticEvidence,
  analyzer: LinguisticAnalyzerPort,
  submittedAnswer: string,
  input: {
    contextText: string;
    targetStartOffset: number;
    targetEndOffset: number;
    expectedAnswer: string;
    partOfSpeechHint?: PartOfSpeech;
  },
): LinguisticEvidence {
  if (!analyzer.compareAnswer) return analyzer.inspect({ ...input, submittedAnswer });
  const answer: AnswerLinguisticEvidence = analyzer.compareAnswer(target, submittedAnswer);
  return { ...target, ...answer };
}

function lexicalKeyForTarget(
  blank: Blank,
  answer: string,
  evidence: Pick<LinguisticEvidence, 'lemma' | 'partOfSpeech'>,
): string {
  if (blank.targetLemma) return normalizeLexicalKey(blank.targetLemma);
  if (evidence.lemma && evidence.partOfSpeech !== 'unknown')
    return normalizeLexicalKey(evidence.lemma);
  return normalizeLexicalKey(answer);
}

function effectivePartOfSpeech(blank: Blank, evidence: LinguisticEvidence): PartOfSpeech {
  return blank.partOfSpeechHint === 'unknown' ? evidence.partOfSpeech : blank.partOfSpeechHint;
}

function lexicalKeyFor(blank: Blank, answer: string, evidence: LinguisticEvidence | null): string {
  if (blank.targetLemma) return normalizeLexicalKey(blank.targetLemma);
  if (evidence?.lemma && evidence.partOfSpeech !== 'unknown')
    return normalizeLexicalKey(evidence.lemma);
  return normalizeLexicalKey(answer);
}

function label<T extends ErrorFormTag>(
  tag: T,
  status: 'suggested' | 'confirmed',
  confidence: number,
  evidence: string[],
): AnalysisLabel<T> {
  return { tag, source: 'rule', status, confidence, evidence };
}
