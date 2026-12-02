import { describe, expect, it } from 'vitest';
import {
  countClozeWords,
  generateRuleClozes,
  RuleClozeGenerator,
  selectClozeCandidates,
  validateClozeCandidates,
} from './index.js';
import type { ClozeCandidate } from './types.js';

function candidateForText(text: string, answer: string): ClozeCandidate {
  const startOffset = text.indexOf(answer);
  if (startOffset < 0) throw new Error(`Candidate answer not found in source: ${answer}`);
  return {
    startOffset,
    endOffset: startOffset + answer.length,
    answer,
    hiddenWordCount: countClozeWords(answer),
    reason: 'model',
  };
}

function validatedModelCandidates(text: string, answers: string[]): ClozeCandidate[] {
  const result = validateClozeCandidates(
    text,
    answers.map((answer) => candidateForText(text, answer)),
  );
  if (result.rejected.length) throw new Error('Test model candidates must pass source validation.');
  return result.accepted;
}

describe('rule-based cloze generation', () => {
  it('turns phrase-heavy model candidates into mostly meaningful word blanks', () => {
    const sentences = [
      'Curious foxes carry bright baskets through quiet forests.',
      'Patient owls observe distant valleys before sunrise.',
      'Brave hikers climb steep trails beside clear rivers.',
      'Young artists sketch colorful markets during cool evenings.',
      'Helpful guides describe ancient bridges near green gardens.',
      'Careful bakers prepare sweet loaves before morning markets.',
      'Friendly neighbors share fresh peaches across sunny courtyards.',
      'Silent readers explore mystery novels under warm blankets.',
    ];
    const text = sentences.join(' ');
    const candidates = validatedModelCandidates(
      text,
      sentences.map((sentence) => sentence.slice(0, -1)),
    );
    const selected = selectClozeCandidates(text, candidates, { targetHiddenWordRatio: 0.3 });

    expect(selected.length).toBeGreaterThan(8);
    expect(selected.every((candidate) => candidate.hiddenWordCount === 1)).toBe(true);
    expect(selected.every((candidate) => candidate.reason === 'rule')).toBe(true);
    expect(
      selected.reduce((count, candidate) => count + candidate.hiddenWordCount, 0),
    ).toBeLessThanOrEqual(Math.ceil(countClozeWords(text) * 0.3));
    for (const candidate of selected) {
      expect(text.slice(candidate.startOffset, candidate.endOffset)).toBe(candidate.answer);
    }
  });

  it('obeys hidden-word and blank budgets, keeps a word between blanks, and avoids whole short sentences', () => {
    const sentences = [
      'Curious foxes carry bright baskets through quiet forests.',
      'Patient owls observe distant valleys before sunrise.',
      'Brave hikers climb steep trails beside clear rivers.',
      'Young artists sketch colorful markets during cool evenings.',
      'Helpful guides describe ancient bridges near green gardens.',
      'Careful bakers prepare sweet loaves before morning markets.',
      'Friendly neighbors share fresh peaches across sunny courtyards.',
      'Silent readers explore mystery novels under warm blankets.',
    ];
    const text = sentences.join(' ');
    const candidates = validatedModelCandidates(
      text,
      sentences.map((sentence) => sentence.slice(0, -1)),
    );
    const selected = selectClozeCandidates(text, candidates, {
      targetHiddenWordRatio: 0.5,
      maxBlanks: 4,
    });

    expect(selected.length).toBeLessThanOrEqual(4);
    expect(
      selected.reduce((count, candidate) => count + candidate.hiddenWordCount, 0),
    ).toBeLessThanOrEqual(Math.ceil(countClozeWords(text) * 0.5));
    for (let index = 1; index < selected.length; index += 1) {
      const previous = selected[index - 1]!;
      const current = selected[index]!;
      expect(countClozeWords(text.slice(previous.endOffset, current.startOffset))).toBeGreaterThan(
        0,
      );
    }
    for (const candidate of selected) {
      expect(sentences).not.toContain(candidate.answer + '.');
    }
  });

  it('filters names, numbers, avoided words, and respects vocabulary/listening modes', () => {
    const text =
      'Warren / Canada\n\nOn Monday, Alice visited London with 12,500 books. My friends do not often eat at home; they cooked yesterday.';
    const candidates = validatedModelCandidates(text, [
      'Warren / Canada',
      'On Monday, Alice visited London with 12,500 books',
      'My friends do not often eat at home; they cooked yesterday',
    ]);
    const vocabulary = selectClozeCandidates(text, candidates, {
      mode: 'vocabulary',
      targetHiddenWordRatio: 0.8,
      avoidTerms: ['friends'],
    });
    const listening = selectClozeCandidates(text, candidates, {
      mode: 'listening_discrimination',
      targetHiddenWordRatio: 0.8,
    });
    const vocabularyAnswers = vocabulary.map((candidate) => candidate.answer.toLowerCase());
    const listeningAnswers = listening.map((candidate) => candidate.answer.toLowerCase());

    for (const excluded of ['warren', 'canada', 'monday', 'alice', 'london', '12,500', 'friends']) {
      expect(vocabularyAnswers).not.toContain(excluded);
    }
    expect(vocabularyAnswers).not.toContain('my');
    expect(vocabularyAnswers).not.toContain('do');
    expect(vocabularyAnswers).not.toContain('not');
    expect(listeningAnswers.some((answer) => ['do', 'not', 'at', 'they'].includes(answer))).toBe(
      true,
    );
    expect(listeningAnswers).not.toContain('eat');
  });

  it('preserves only short explicit or Compromise-recognized phrases within the word quota', () => {
    const sentences = [
      'Curious foxes carry bright baskets through quiet forests.',
      'Patient owls observe distant valleys before sunrise.',
      'Brave hikers look forward to peaceful mountain mornings.',
      'Young artists sketch colorful markets during cool evenings.',
      'Helpful guides describe ancient bridges near green gardens.',
      'Careful bakers prepare sweet loaves before morning markets.',
      'Friendly neighbors share fresh peaches across sunny courtyards.',
      'Silent readers explore mystery novels under warm blankets.',
      'Tired workers gave up old habits after careful planning.',
    ];
    const text = sentences.join(' ');
    const modelAnswers = sentences
      .filter((sentence) => !sentence.includes('look forward to') && !sentence.includes('gave up'))
      .map((sentence) => sentence.slice(0, -1));
    modelAnswers.push('Brave hikers', 'look forward to', 'peaceful mountain mornings');
    modelAnswers.push('Tired workers', 'gave up', 'old habits after careful planning');
    const candidates = validatedModelCandidates(text, modelAnswers);
    const selected = selectClozeCandidates(text, candidates, {
      targetHiddenWordRatio: 0.4,
      preferredPhrases: ['look forward to'],
    });
    const phrases = selected.filter((candidate) => candidate.hiddenWordCount > 1);

    expect(selected.some((candidate) => candidate.answer === 'look forward to')).toBe(true);
    expect(selected.some((candidate) => candidate.answer === 'gave up')).toBe(true);
    expect(phrases.every((candidate) => candidate.hiddenWordCount <= 3)).toBe(true);
    expect(phrases.filter((candidate) => candidate.answer === 'look forward to')[0]?.reason).toBe(
      'model',
    );
    expect(phrases.length).toBeLessThanOrEqual(Math.floor(selected.length / 4));
    expect(
      selected.reduce((count, candidate) => count + candidate.hiddenWordCount, 0),
    ).toBeLessThanOrEqual(Math.ceil(countClozeWords(text) * 0.4));
  });

  it('returns no candidates for zero ratio, manual mode, or empty model output', () => {
    const text = 'Patient owls observe distant valleys before sunrise.';
    const candidates = validatedModelCandidates(text, ['Patient owls observe distant valleys']);

    expect(selectClozeCandidates(text, [], { targetHiddenWordRatio: 0.2 })).toEqual([]);
    expect(selectClozeCandidates(text, candidates, { targetHiddenWordRatio: 0 })).toEqual([]);
    expect(selectClozeCandidates(text, candidates, { mode: 'manual' })).toEqual([]);
  });

  it('groups Compromise-tagged phrasal verbs into source-backed phrase blanks', () => {
    const source = 'After the storm, they gave up their plans and carried on working.';
    const candidates = generateRuleClozes(source, {
      mode: 'vocabulary',
      targetHiddenWordRatio: 0.2,
    });
    const phrasal = candidates.filter((candidate) =>
      ['gave up', 'carried on'].includes(candidate.answer),
    );

    expect(phrasal).toHaveLength(1);
    expect(phrasal[0]?.hiddenWordCount).toBe(2);
    expect(source.slice(phrasal[0]!.startOffset, phrasal[0]!.endOffset)).toBe(phrasal[0]!.answer);
  });

  it('prioritizes historical weak terms and applies avoided terms to automatic candidates', () => {
    const source =
      'Curious foxes follow a narrow path through the forest. Patient owls watch from a branch near the river.';
    const candidates = generateRuleClozes(source, {
      targetHiddenWordRatio: 0.12,
      weakTerms: ['river'],
      avoidTerms: ['forest'],
    });

    expect(candidates.some((candidate) => candidate.answer.toLowerCase() === 'river')).toBe(true);
    expect(candidates.some((candidate) => candidate.answer.toLowerCase() === 'forest')).toBe(false);
  });

  it('keeps vocabulary on content words and listening on function words or actual inflections', () => {
    const source = 'My friends do not often eat at home; they cooked yesterday.';
    const vocabulary = generateRuleClozes(source, {
      mode: 'vocabulary',
      targetHiddenWordRatio: 0.8,
    });
    const listening = generateRuleClozes(source, {
      mode: 'listening_discrimination',
      targetHiddenWordRatio: 0.8,
    });
    const vocabularyAnswers = vocabulary.map((candidate) => candidate.answer.toLowerCase());
    const listeningAnswers = listening.map((candidate) => candidate.answer.toLowerCase());

    expect(vocabularyAnswers).not.toEqual(listeningAnswers);
    expect(vocabularyAnswers).not.toContain('my');
    expect(vocabularyAnswers).not.toContain('do');
    expect(vocabularyAnswers).not.toContain('not');
    expect(listeningAnswers).not.toContain('eat');
    expect(listeningAnswers.some((answer) => ['friends', 'cooked'].includes(answer))).toBe(true);
    expect(
      listeningAnswers.some((answer) => ['my', 'do', 'not', 'at', 'they'].includes(answer)),
    ).toBe(true);
  });

  it('does not blank speaker labels, named entities, dates, or complex numbers', () => {
    const source =
      'Warren / Canada\n\nOn Monday, Alice visited London with 12,500 books. Later, the group returned home.';
    const candidates = generateRuleClozes(source, {
      targetHiddenWordRatio: 0.8,
      mode: 'comprehensive',
    });
    const answers = candidates.map((candidate) => candidate.answer.toLowerCase());

    for (const excluded of ['warren', 'canada', 'monday', 'alice', 'london']) {
      expect(answers).not.toContain(excluded);
    }
    expect(candidates.some((candidate) => /\d/u.test(candidate.answer))).toBe(false);
  });

  it('is deterministic, avoids repeated words and adjacent holes, and spreads blanks through long text', () => {
    const source = [
      'Curious foxes watch blue birds near quiet fields.',
      'Patient otters follow small fish through deep rivers.',
      'Brave hikers carry heavy packs across rocky trails.',
      'Old bridges cross wide valleys beside bright farms.',
      'Young artists paint gentle scenes during summer mornings.',
      'Careful bakers prepare sweet bread before local markets.',
      'Silent readers choose mystery novels under warm blankets.',
      'Friendly guides lead new visitors toward hidden gardens.',
    ].join(' ');
    const options = { targetHiddenWordRatio: 0.2, mode: 'comprehensive' as const };
    const candidates = generateRuleClozes(source, options);

    expect(generateRuleClozes(source, options)).toEqual(candidates);
    expect(new Set(candidates.map((candidate) => candidate.answer.toLowerCase())).size).toBe(
      candidates.length,
    );
    expect(candidates[0]!.startOffset).toBeLessThan(source.length * 0.25);
    expect(candidates.at(-1)!.startOffset).toBeGreaterThan(source.length * 0.75);
    for (let index = 1; index < candidates.length; index += 1) {
      const previous = candidates[index - 1]!;
      const current = candidates[index]!;
      expect(
        countClozeWords(source.slice(previous.endOffset, current.startOffset)),
      ).toBeGreaterThan(0);
    }
  });

  it('counts full contractions and abbreviations as single tokens and keeps UTF-16 spans exact', () => {
    const source = '🦉 Cats like Dr. Smith, e.g. stories by Ada. They don’t mind 12,500 books.';
    const selections = [
      ['Cats', 1],
      ['Dr.', 1],
      ['e.g.', 1],
      ['don’t', 1],
      ['12,500', 1],
    ].map(([answer, hiddenWordCount]) => {
      const value = String(answer);
      const startOffset = source.indexOf(value);
      return {
        startOffset,
        endOffset: startOffset + value.length,
        answer: value,
        hiddenWordCount: Number(hiddenWordCount),
      };
    });
    const result = validateClozeCandidates(source, selections);

    expect(countClozeWords('Dr. Smith can’t use e.g. examples.')).toBe(6);
    expect(result.accepted.map((candidate) => candidate.answer)).toEqual([
      'Cats',
      'Dr.',
      'e.g.',
      'don’t',
      '12,500',
    ]);
    expect(result.rejected).toEqual([]);
    for (const candidate of result.accepted) {
      expect(source.slice(candidate.startOffset, candidate.endOffset)).toBe(candidate.answer);
    }
  });

  it('rejects word-internal, punctuation-only and cross-sentence candidate ranges', () => {
    const source = 'Cats chase mice. Birds fly.';
    const partialStart = source.indexOf('Cats') + 1;
    const punctuationStart = source.indexOf('.');
    const crossStart = source.indexOf('chase');
    const crossEnd = source.indexOf('Birds') + 'Birds'.length;
    const candidates = [
      {
        startOffset: partialStart,
        endOffset: source.indexOf('Cats') + 'Cats'.length,
        answer: 'ats',
        hiddenWordCount: 1,
      },
      {
        startOffset: punctuationStart,
        endOffset: punctuationStart + 1,
        answer: '.',
        hiddenWordCount: 1,
      },
      {
        startOffset: crossStart,
        endOffset: crossEnd,
        answer: source.slice(crossStart, crossEnd),
        hiddenWordCount: 3,
      },
    ];

    expect(validateClozeCandidates(source, candidates)).toMatchObject({
      accepted: [],
      rejected: [
        { reason: 'invalid_range' },
        { reason: 'invalid_range' },
        { reason: 'invalid_range' },
      ],
    });
  });

  it('uses the shared generator port and reports rule provenance', async () => {
    const text = 'The patient foxes were exploring a quiet field.';
    const options = { mode: 'vocabulary' as const, targetHiddenWordRatio: 0.2 };
    const result = await new RuleClozeGenerator().generate({ text, options });

    expect(result.generator).toBe('public-rules-v2');
    expect(result.candidates).toEqual(generateRuleClozes(text, options));
  });
});
