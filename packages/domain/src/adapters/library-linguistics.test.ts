import { describe, expect, it } from 'vitest';
import { LibraryLinguisticAnalyzer } from './library-linguistics.js';

describe('LibraryLinguisticAnalyzer split evidence methods', () => {
  it('combines target and answer evidence into the legacy inspect result field-for-field', () => {
    const analyzer = new LibraryLinguisticAnalyzer({ correct: () => true });
    const input = {
      contextText: 'The dogs were running outside.',
      targetStartOffset: 4,
      targetEndOffset: 8,
      expectedAnswer: 'dogs',
      submittedAnswer: 'dog',
      partOfSpeechHint: 'noun' as const,
    };
    const target = analyzer.inspectTarget(input);
    const compared = analyzer.compareAnswer(target, input.submittedAnswer);

    expect({ ...target, ...compared }).toEqual(analyzer.inspect(input));
  });

  it('retains the pre-split noun analysis output', () => {
    const analyzer = new LibraryLinguisticAnalyzer({ correct: () => true });

    expect(
      analyzer.inspect({
        contextText: 'These cats are walking quickly.',
        targetStartOffset: 6,
        targetEndOffset: 10,
        expectedAnswer: 'cats',
        submittedAnswer: 'cat',
        partOfSpeechHint: 'noun',
      }),
    ).toEqual({
      expectedTokens: ['cats'],
      submittedTokens: ['cat'],
      changes: [
        { kind: 'removed', words: ['cats'] },
        { kind: 'added', words: ['cat'] },
      ],
      partOfSpeech: 'noun',
      posEvidence: ['compromise:Noun,Plural confidence=0.2', 'explicit-part-of-speech-hint:noun'],
      lemma: 'cat',
      expectedNounSingular: 'cat',
      expectedVerbInfinitive: null,
      expectedAdjectiveBase: null,
      submittedLooksLikeKnownWord: true,
      expectedLooksLikeKnownWord: true,
      editDistance: 1,
    });
  });

  it('retains the pre-split phrase analysis output', () => {
    const analyzer = new LibraryLinguisticAnalyzer({ correct: () => true });

    expect(
      analyzer.inspect({
        contextText: "Don't forget the ice cream.",
        targetStartOffset: 16,
        targetEndOffset: 25,
        expectedAnswer: 'ice cream',
        submittedAnswer: 'ice',
        partOfSpeechHint: 'unknown',
      }),
    ).toEqual({
      expectedTokens: ['ice', 'cream'],
      submittedTokens: ['ice'],
      changes: [{ kind: 'removed', words: ['cream'] }],
      partOfSpeech: 'noun',
      posEvidence: ['compromise:Noun,Uncountable', 'compromise:Noun,Singular confidence=0.1'],
      lemma: 'ice cream',
      expectedNounSingular: 'ice cream',
      expectedVerbInfinitive: null,
      expectedAdjectiveBase: null,
      submittedLooksLikeKnownWord: true,
      expectedLooksLikeKnownWord: null,
      editDistance: null,
    });
  });
});
