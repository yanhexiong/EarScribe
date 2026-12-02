import nlp from 'compromise';
import { diffArrays } from 'diff';
import dictionary from 'dictionary-en';
import { distance } from 'fastest-levenshtein';
import nspell from 'nspell';
import type { PartOfSpeech } from '@listening/contracts';
import type {
  LinguisticAnalyzerInput,
  LinguisticTargetInput,
  LinguisticAnalyzerPort,
  LinguisticEvidence,
  TargetLinguisticEvidence,
  TokenChange,
} from '../ports/linguistics.js';
import { normalizeAnswer } from '../text-normalization.js';

interface TaggedTerm {
  text: string;
  tags?: string[];
  confidence?: number;
  switch?: string;
}

interface TaggedSentence {
  terms?: TaggedTerm[];
}

interface SpellChecker {
  correct(word: string): boolean;
}

/**
 * Adapter around established English NLP, diff, and dictionary packages.
 * The adapter returns evidence only; domain rules decide whether to label or abstain.
 */
export class LibraryLinguisticAnalyzer implements LinguisticAnalyzerPort {
  constructor(private readonly spellChecker: SpellChecker) {}

  inspect(input: LinguisticAnalyzerInput): LinguisticEvidence {
    const target = this.inspectTarget(input);
    return {
      ...target,
      ...this.compareAnswer(target, input.submittedAnswer),
    };
  }

  inspectTarget(input: LinguisticTargetInput): TargetLinguisticEvidence {
    const expectedTokens = surfaceTokens(input.expectedAnswer);
    const contextTerms = taggedTerms(input.contextText);
    const prefixTerms = surfaceTokens(input.contextText.slice(0, input.targetStartOffset));
    const expectedTermCount = expectedTokens.length;
    const targetTerms = contextTerms.slice(
      prefixTerms.length,
      prefixTerms.length + expectedTermCount,
    );
    const hasExternalContext = contextTerms.length > targetTerms.length;
    const targetTags = [...new Set(targetTerms.flatMap((term) => term.tags ?? []))];
    const posEvidence = targetTerms.map((term) => {
      const confidence = term.confidence === undefined ? '' : ` confidence=${term.confidence}`;
      const alternate = term.switch ? ` switch=${term.switch}` : '';
      return `compromise:${(term.tags ?? []).join(',') || 'no-tags'}${confidence}${alternate}`;
    });

    let partOfSpeech = mapPartOfSpeech(targetTags);
    if (
      !hasExternalContext &&
      targetTerms.some((term) => term.confidence !== undefined || term.switch)
    ) {
      partOfSpeech = 'unknown';
    }
    if (
      targetTerms.some(
        (term) =>
          (term.switch?.includes('Noun') && term.tags?.includes('Verb')) ||
          (term.switch?.includes('Verb') && term.tags?.includes('Noun')),
      )
    ) {
      partOfSpeech = 'unknown';
    }
    if (input.partOfSpeechHint && input.partOfSpeechHint !== 'unknown') {
      partOfSpeech = input.partOfSpeechHint;
      posEvidence.push(`explicit-part-of-speech-hint:${input.partOfSpeechHint}`);
    }

    const expectedDoc = nlp(input.expectedAnswer);
    const expectedNounSingular = expectedDoc.nouns().toSingular().text() || null;
    const expectedVerbInfinitive = expectedDoc.verbs().toInfinitive().text() || null;
    const expectedAdjectiveBase = null;
    const lemma =
      partOfSpeech === 'noun'
        ? expectedNounSingular
        : partOfSpeech === 'verb'
          ? expectedVerbInfinitive
          : null;

    const singleExpected = expectedTokens.length === 1 ? normalizeAnswer(expectedTokens[0]) : null;
    const expectedLooksLikeKnownWord =
      singleExpected && !/[']/u.test(singleExpected)
        ? this.spellChecker.correct(singleExpected)
        : null;
    return {
      expectedTokens,
      partOfSpeech,
      posEvidence,
      lemma,
      expectedNounSingular,
      expectedVerbInfinitive,
      expectedAdjectiveBase,
      expectedLooksLikeKnownWord,
    };
  }

  compareAnswer(target: TargetLinguisticEvidence, submittedAnswer: string) {
    const submittedTokens = surfaceTokens(submittedAnswer);
    const changes: TokenChange[] = diffArrays(
      target.expectedTokens.map((word) => word.toLowerCase()),
      submittedTokens.map((word) => word.toLowerCase()),
    )
      .filter((part) => part.added || part.removed)
      .map((part) => ({
        kind: part.added ? 'added' : 'removed',
        words: part.value,
      }));
    const singleExpected =
      target.expectedTokens.length === 1 ? normalizeAnswer(target.expectedTokens[0]) : null;
    const singleSubmitted =
      submittedTokens.length === 1 ? normalizeAnswer(submittedTokens[0]) : null;
    const submittedLooksLikeKnownWord =
      singleSubmitted && !/[']/u.test(singleSubmitted)
        ? this.spellChecker.correct(singleSubmitted)
        : null;
    return {
      submittedTokens,
      changes,
      submittedLooksLikeKnownWord,
      editDistance:
        singleExpected && singleSubmitted ? distance(singleExpected, singleSubmitted) : null,
    };
  }
}

let defaultSpellChecker: SpellChecker | undefined;

/** The dictionary is built on first use; runtimes pass their process-wide checker instead. */
export function createLibraryLinguisticAnalyzer(
  spellChecker: SpellChecker = {
    correct: (word) => (defaultSpellChecker ??= nspell(dictionary)).correct(word),
  },
): LibraryLinguisticAnalyzer {
  return new LibraryLinguisticAnalyzer(spellChecker);
}

function surfaceTokens(text: string): string[] {
  return taggedTerms(text).map((term) => term.text);
}

const taggedTextCache = new Map<string, TaggedTerm[]>();

function taggedTerms(text: string): TaggedTerm[] {
  const cached = taggedTextCache.get(text);
  if (cached) {
    taggedTextCache.delete(text);
    taggedTextCache.set(text, cached);
    return cached;
  }
  const sentences = nlp(text).terms().json() as TaggedSentence[];
  const terms = sentences.flatMap((sentence) => sentence.terms ?? []);
  taggedTextCache.set(text, terms);
  if (taggedTextCache.size > 512) taggedTextCache.delete(taggedTextCache.keys().next().value!);
  return terms;
}

function mapPartOfSpeech(tags: string[]): PartOfSpeech {
  const noun = tags.includes('Noun');
  const verb = tags.includes('Verb');
  if (noun && verb) return 'unknown';
  if (noun) return 'noun';
  if (verb) return 'verb';
  if (tags.includes('Adjective')) return 'adjective';
  if (tags.includes('Adverb')) return 'adverb';
  if (tags.length === 0) return 'unknown';
  return 'other';
}
