import { describe, expect, it } from 'vitest';
import { tokenizeClozeText, validateClozeCandidates } from '../cloze.js';
import type { AlignedWord, ClozeCandidate } from '../types.js';
import {
  ABSOLUTE_EVIDENCE_SELECTOR_MODEL,
  EVIDENCE_SELECTOR_MODEL,
  RULE_FALLBACK_SELECTOR_MODEL,
  evidenceFeatureContributions,
  explainEvidenceFeatures,
  extractEvidenceFeatures,
  getEvidenceHistoryTerms,
  generateEvidenceClozes,
  scoreEvidenceCandidate,
  scoreEvidenceClozeCandidates,
  scoreEvidenceFeatures,
  selectEvidenceClozeCandidates,
} from './index.js';
import type { ScoredEvidenceCandidate } from './types.js';
import { collectEvidenceCandidates } from './candidates.js';

function alignedWords(text: string, status: AlignedWord['status'] = 'aligned'): AlignedWord[] {
  return tokenizeClozeText(text).map((token, index) => ({
    text: token.text,
    sourceStartOffset: token.start,
    sourceEndOffset: token.end,
    timeStartMs: index * 240,
    timeEndMs: index * 240 + 125,
    status,
    confidence: 0.82,
    evidence: ['test'],
  }));
}

function measuredWords(
  text: string,
  durationFor: (token: ReturnType<typeof tokenizeClozeText>[number], index: number) => number,
  confidenceFor: (
    token: ReturnType<typeof tokenizeClozeText>[number],
    index: number,
  ) => number = () => 0.8,
): AlignedWord[] {
  let timeMs = 0;
  let previousSentence = -1;
  return tokenizeClozeText(text).map((token, index) => {
    if (token.sentenceIndex !== previousSentence) {
      if (previousSentence >= 0) timeMs += 1000;
      previousSentence = token.sentenceIndex;
    }
    const durationMs = durationFor(token, index);
    const word = {
      text: token.text,
      sourceStartOffset: token.start,
      sourceEndOffset: token.end,
      timeStartMs: timeMs,
      timeEndMs: timeMs + durationMs,
      status: 'needs_review' as const,
      confidence: confidenceFor(token, index),
      evidence: ['test'],
    };
    timeMs += durationMs + 20;
    return word;
  });
}

function repeatSentence(sentence: string, count: number): string {
  return Array.from({ length: count }, () => sentence).join(' ');
}

function candidateAt(text: string, tokenIndex: number): ClozeCandidate {
  const token = tokenizeClozeText(text)[tokenIndex];
  if (!token) throw new Error(`No token at index ${tokenIndex}`);
  return {
    startOffset: token.start,
    endOffset: token.end,
    answer: text.slice(token.start, token.end),
    hiddenWordCount: 1,
    reason: 'rule',
  };
}

function scoredAt(
  text: string,
  tokenIndex: number,
  pMiss: number,
  features: ScoredEvidenceCandidate['selection']['features'] = { frequency: 1 },
): ScoredEvidenceCandidate {
  return {
    ...candidateAt(text, tokenIndex),
    selection: {
      model: EVIDENCE_SELECTOR_MODEL,
      pMiss,
      reasons: [],
      features,
    },
  };
}

function selectionInput(
  text: string,
  candidates: readonly ScoredEvidenceCandidate[],
  options: { targetHiddenWordRatio?: number; maxBlanks?: number } = {},
  difficulty: 'auto' | 'easy' | 'medium' | 'hard' = 'medium',
  maxPerSentence?: number,
  strategy?: 'quantile-v1' | 'absolute-v1',
) {
  return {
    text,
    candidates,
    options,
    difficulty,
    maxPerSentence,
    strategy,
  };
}

const noListeningFeatures = [
  'compression',
  'localRate',
  'linking',
  'unreleasedEnding',
  'weakWord',
  'lowConfidence',
  'homophone',
  'minimalPair',
  'negative',
];

describe('evidence cloze selection', () => {
  it('moves the automatic ranking window with the learner level', () => {
    const text = 'Alpha bravo charlie delta echo foxtrot golf hotel india.';
    const candidates = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((miss, index) =>
      scoredAt(text, index, miss),
    );
    const selectAt = (level: number) =>
      selectEvidenceClozeCandidates({
        ...selectionInput(text, candidates, { targetHiddenWordRatio: 1, maxBlanks: 1 }, 'auto'),
        level,
      }).map(
        (candidate) =>
          candidates.find((item) => item.startOffset === candidate.startOffset)!.selection.pMiss,
      );

    expect(selectAt(0.3)).toEqual([0.3]);
    expect(selectAt(0.7)).toEqual([0.7]);
  });

  it('is deterministic and independent of scored-candidate input order', () => {
    const text =
      'Curious travelers quickly explore bright gardens. Gentle neighbors share fresh stories. Patient artists sketch vivid scenes.';
    const input = {
      text,
      options: { targetHiddenWordRatio: 0.3, maxBlanks: 4 },
      difficulty: 'medium' as const,
      alignedWords: alignedWords(text),
      alignmentValid: true,
      history: { curious: { correctCount: 0, incorrectCount: 2, daysSinceLastAttempt: 9 } },
    };
    const first = generateEvidenceClozes(input);
    expect(generateEvidenceClozes(input)).toEqual(first);

    const tokens = tokenizeClozeText(text);
    const candidates = collectEvidenceCandidates(text, tokens, input.options).map((entry) =>
      scoreEvidenceCandidate({
        text,
        candidate: entry.candidate,
        difficulty: input.difficulty,
        alignedWords: input.alignedWords,
        alignmentValid: true,
        history: input.history,
      }),
    );
    expect(
      selectEvidenceClozeCandidates({
        text,
        candidates: [...candidates].reverse(),
        options: input.options,
        difficulty: input.difficulty,
      }),
    ).toEqual(
      selectEvidenceClozeCandidates({
        text,
        candidates,
        options: input.options,
        difficulty: input.difficulty,
      }),
    );
  });

  it.each([
    ['alignment missing', undefined, false],
    ['alignment stale', alignedWords('We know that answer.'), false],
  ])('omits all listening evidence when %s', (_label, words, alignmentValid) => {
    const text = 'We know that answer.';
    const history = { know: { correctCount: 1, incorrectCount: 2, daysSinceLastAttempt: 6 } };
    const base = generateEvidenceClozes({
      text,
      options: { targetHiddenWordRatio: 0.8, maxBlanks: 3 },
      history,
    });
    const result = generateEvidenceClozes({
      text,
      options: { targetHiddenWordRatio: 0.8, maxBlanks: 3 },
      alignedWords: words,
      alignmentValid,
      history,
    });

    expect(result).toEqual(base);
    expect(
      result.candidates.every((candidate) =>
        noListeningFeatures.every((name) => !(name in (candidate.selection?.features ?? {}))),
      ),
    ).toBe(true);
    expect(
      result.candidates
        .flatMap((candidate) => candidate.selection?.reasons ?? [])
        .some((reason) =>
          [
            '读得很快',
            '语速快',
            '连读',
            '词尾易丢',
            '弱读',
            '发音含糊',
            '同音词',
            '易混词',
            '否定',
          ].includes(reason),
        ),
    ).toBe(false);
  });

  it.each([
    ['at the sentence-rate boundary', 164, true],
    ['below the sentence-rate boundary', 166, false],
  ])('applies the fast-sentence rate threshold %s', (_label, durationMs, expectedLabel) => {
    const text = repeatSentence('I see birds.', 25);
    const words = measuredWords(text, (token) => (token.sentenceIndex === 0 ? durationMs : 200));
    const scored = scoreEvidenceCandidate({
      text,
      candidate: candidateAt(text, 0),
      alignedWords: words,
      alignmentValid: true,
    });

    expect(scored.selection.reasons.includes('语速快')).toBe(expectedLabel);
  });

  it('uses reasonable needs-review timings for listening evidence', () => {
    const text = 'We know that answer.';
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 1),
      alignedWords: alignedWords(text, 'needs_review'),
      alignmentValid: true,
    });

    expect(features.compression).toBeDefined();
    expect(features.lowConfidence).toBe(0);

    const floorIncluded = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 1),
      alignedWords: alignedWords(text).map((word) => ({ ...word, confidence: 0.5 })),
      alignmentValid: true,
    });
    expect(floorIncluded.compression).toBeDefined();

    const missingConfidence = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 1),
      alignedWords: alignedWords(text).map((word) => ({ ...word, confidence: null })),
      alignmentValid: true,
    });
    expect(missingConfidence.compression).toBeDefined();
    expect(missingConfidence).not.toHaveProperty('lowConfidence');
  });

  it('uses material medians as zero points for typical duration and confidence', () => {
    const text = repeatSentence('I see birds.', 25);
    const words = measuredWords(text, () => 100);
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 0),
      alignedWords: words,
      alignmentValid: true,
    });

    expect(features.compression).toBe(0);
    expect(features.lowConfidence).toBe(0);
    expect(features.localRate).toBe(0);
    const result = scoreEvidenceCandidate({
      text,
      candidate: candidateAt(text, 0),
      alignedWords: words,
      alignmentValid: true,
    });
    expect(result.selection.reasons).not.toContain('读得很快');
    expect(result.selection.reasons).not.toContain('发音含糊');
  });

  it('compares function words against their own syllable group median', () => {
    const text = repeatSentence('I see birds.', 25);
    const tokens = tokenizeClozeText(text);
    const words = measuredWords(text, (token) => (token.normalized === 'i' ? 80 : 200));
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 0),
      alignedWords: words,
      alignmentValid: true,
    });

    expect(tokens[0]?.normalized).toBe('i');
    expect(features.compression).toBe(0);
  });

  it('falls back to the material per-syllable median when a group has fewer than 20 words', () => {
    const text = 'I see birds.';
    const words = measuredWords(text, (token) => (token.normalized === 'i' ? 100 : 200));
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 0),
      alignedWords: words,
      alignmentValid: true,
    });

    expect(features.compression).toBeGreaterThan(0);
  });

  it('scales each 3+ syllable fallback by the token syllable count', () => {
    const text = 'I say computer information.';
    const words = measuredWords(text, (_token, index) => (index < 2 ? 100 : 300));
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 3),
      alignedWords: words,
      alignmentValid: true,
    });

    expect(features.compression).toBeGreaterThan(0);
  });

  it.each([
    ['at the fast boundary', 140, true],
    ['just outside the fast boundary', 142, false],
  ])('applies the read-fast ratio threshold %s', (_label, durationMs, expectedLabel) => {
    const text = repeatSentence('I see birds.', 25);
    const words = measuredWords(text, (token, index) =>
      token.normalized === 'see' && index === 1 ? durationMs : 200,
    );
    const scored = scoreEvidenceCandidate({
      text,
      candidate: candidateAt(text, 1),
      alignedWords: words,
      alignmentValid: true,
    });

    expect(scored.selection.reasons.includes('读得很快')).toBe(expectedLabel);
  });

  it.each([
    ['at the confidence boundary', 0.6, false],
    ['below the confidence boundary', 0.59, true],
  ])(
    'applies the unclear-pronunciation confidence threshold %s',
    (_label, confidence, expected) => {
      const text = repeatSentence('I see birds.', 25);
      const words = measuredWords(
        text,
        () => 100,
        (token, index) => (token.normalized === 'see' && index === 1 ? confidence : 0.8),
      );
      const scored = scoreEvidenceCandidate({
        text,
        candidate: candidateAt(text, 1),
        alignedWords: words,
        alignmentValid: true,
      });

      expect(scored.selection.reasons.includes('发音含糊')).toBe(expected);
    },
  );

  it('does not classify an s ending as an unreleased stop', () => {
    const text = 'Cats run.';
    const words = measuredWords(text, () => 100);
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 0),
      alignedWords: words,
      alignmentValid: true,
    });

    expect(features.unreleasedEnding).toBe(0);
    const stopText = 'Wait now.';
    const stopFeatures = extractEvidenceFeatures({
      text: stopText,
      candidate: candidateAt(stopText, 0),
      alignedWords: measuredWords(stopText, () => 100),
      alignmentValid: true,
    });
    expect(stopFeatures.unreleasedEnding).toBe(1);
  });

  it('keeps linking and weak-word evidence binary and never leaves scored candidates without reasons', () => {
    const linkingText = 'Cats wait out.';
    const linkedWords = measuredWords(linkingText, () => 50);
    const linked = extractEvidenceFeatures({
      text: linkingText,
      candidate: candidateAt(linkingText, 2),
      alignedWords: linkedWords,
      alignmentValid: true,
    });
    expect(linked.linking).toBe(1);

    const weakText = repeatSentence('I need the answer.', 25);
    const typicalWeak = extractEvidenceFeatures({
      text: weakText,
      candidate: candidateAt(weakText, 2),
      alignedWords: measuredWords(weakText, () => 100),
      alignmentValid: true,
    });
    expect(typicalWeak.weakWord).toBe(0);
    const reducedWeak = extractEvidenceFeatures({
      text: weakText,
      candidate: candidateAt(weakText, 2),
      alignedWords: measuredWords(weakText, (token, index) =>
        token.normalized === 'the' && index === 2 ? 60 : 100,
      ),
      alignmentValid: true,
    });
    expect(reducedWeak.weakWord).toBe(1);

    const text = 'Curious travelers explore bright gardens.';
    const candidates = scoreEvidenceClozeCandidates({
      text,
      options: { targetHiddenWordRatio: 1 },
      alignedWords: measuredWords(text, () => 100),
      alignmentValid: true,
    });
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((candidate) => candidate.selection.reasons.length > 0)).toBe(true);
  });

  it('excludes low-confidence and non-monotonic timings while retaining the confidence feature', () => {
    const text = 'We know that answer.';
    const lowConfidence = alignedWords(text, 'needs_review').map((word, index) => ({
      ...word,
      confidence: index === 3 ? 0.49 : 0.82,
    }));
    const lowFeatures = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 3),
      alignedWords: lowConfidence,
      alignmentValid: true,
    });
    expect(lowFeatures).not.toHaveProperty('compression');
    expect(lowFeatures).not.toHaveProperty('localRate');
    expect(lowFeatures.lowConfidence).toBeCloseTo((0.82 - 0.49) / 0.82, 12);
    expect(
      Object.values(lowFeatures).every(
        (value) => Number.isFinite(value) && value >= 0 && value <= 1,
      ),
    ).toBe(true);
    const lowConfidenceCandidate = scoreEvidenceCandidate({
      text,
      candidate: candidateAt(text, 3),
      alignedWords: lowConfidence,
      alignmentValid: true,
    });
    expect(lowConfidenceCandidate.selection.reasons).toContain('发音含糊');
    expect(lowConfidenceCandidate.selection.reasons).not.toContain('读得很快');

    const nonMonotonic = alignedWords(text).map((word, index) =>
      index === 2 ? { ...word, timeStartMs: 100, timeEndMs: 225 } : word,
    );
    const invalidTimingFeatures = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 2),
      alignedWords: nonMonotonic,
      alignmentValid: true,
    });
    expect(invalidTimingFeatures).not.toHaveProperty('compression');

    const lowConfidenceOutOfOrder = alignedWords(text).map((word, index) =>
      index === 1 ? { ...word, timeStartMs: 1000, timeEndMs: 1125, confidence: 0.49 } : word,
    );
    const laterValidFeatures = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 2),
      alignedWords: lowConfidenceOutOfOrder,
      alignmentValid: true,
    });
    expect(laterValidFeatures.compression).toBeDefined();
  });

  it.each([29, 2001])('excludes a word whose aligned duration is %i ms', (duration) => {
    const text = 'We know that answer.';
    const words = alignedWords(text).map((word, index) =>
      index === 1 ? { ...word, timeEndMs: word.timeStartMs! + duration } : word,
    );
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 1),
      alignedWords: words,
      alignmentValid: true,
    });
    expect(features).not.toHaveProperty('compression');
    expect(features).not.toHaveProperty('lowConfidence');
  });

  it.each([30, 2000])('accepts the inclusive aligned duration bound of %i ms', (duration) => {
    const text = 'We know that answer.';
    const words = alignedWords(text).map((word, index) =>
      index === 1
        ? { ...word, timeEndMs: word.timeStartMs! + duration }
        : index > 1 && duration === 2000
          ? {
              ...word,
              timeStartMs: word.timeStartMs! + duration,
              timeEndMs: word.timeEndMs! + duration,
            }
          : word,
    );
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, 1),
      alignedWords: words,
      alignmentValid: true,
    });
    expect(features.compression).toBeDefined();
  });

  it('keeps group features missing rather than substituting zero-valued evidence', () => {
    const text = 'The quick brown fox jumps over every fence.';
    const candidate = candidateAt(text, 2);
    const noHistory = extractEvidenceFeatures({ text, candidate });
    const history = extractEvidenceFeatures({
      text,
      candidate,
      history: { brown: { correctCount: 0, incorrectCount: 1, daysSinceLastAttempt: 2 } },
    });
    expect(noListeningFeatures.every((name) => !(name in noHistory))).toBe(true);
    expect(noHistory).not.toHaveProperty('historyMiss');
    expect(history.historyMiss).toBeGreaterThan(0);

    const weakTermWithoutHistory = generateEvidenceClozes({
      text,
      options: { weakTerms: ['brown'], targetHiddenWordRatio: 0.8, maxBlanks: 3 },
    });
    expect(
      weakTermWithoutHistory.candidates.every(
        (item) => !('historyMiss' in (item.selection?.features ?? {})),
      ),
    ).toBe(true);
  });

  it('generates reduced phrases as one candidate and attaches bounded reasons', () => {
    const text = 'I want to hear the story.';
    const entries = collectEvidenceCandidates(text, tokenizeClozeText(text), {
      targetHiddenWordRatio: 0.5,
    });
    const phrase = entries.find((entry) => entry.candidate.answer === 'want to');
    expect(phrase?.candidate.hiddenWordCount).toBe(2);
    expect(getEvidenceHistoryTerms(text, { targetHiddenWordRatio: 0.5 })).toContain('want to');

    const scored = scoreEvidenceCandidate({
      text,
      candidate: phrase!.candidate,
      alignedWords: alignedWords(text),
      alignmentValid: true,
    });
    expect(scored.selection.reasons.length).toBeLessThanOrEqual(3);
    expect(
      Object.values(scored.selection.features).every((value) => value >= 0 && value <= 1),
    ).toBe(true);
    expect(explainEvidenceFeatures(scored.selection.features).length).toBeLessThanOrEqual(3);
  });

  it('selects repeated reduced phrases as whole blanks and blocks adjacent phrases', () => {
    const text = 'We want to learn, then we want to listen closely.';
    const phrases = collectEvidenceCandidates(text, tokenizeClozeText(text), {
      targetHiddenWordRatio: 1,
    }).filter((item) => item.candidate.answer === 'want to');
    const scored = phrases.map((item) => ({
      ...item.candidate,
      selection: {
        model: EVIDENCE_SELECTOR_MODEL,
        pMiss: 0.4,
        reasons: ['连读'],
        features: { linking: 1 },
      },
    }));
    const selected = selectEvidenceClozeCandidates({
      ...selectionInput(text, scored, { targetHiddenWordRatio: 1 }),
      maxPerSentence: 8,
    });
    expect(selected).toHaveLength(2);
    expect(selected.every((item) => item.answer === 'want to' && item.hiddenWordCount === 2)).toBe(
      true,
    );

    const shortText = 'We want to learn.';
    const phrase = collectEvidenceCandidates(shortText, tokenizeClozeText(shortText), {
      targetHiddenWordRatio: 1,
    }).find((item) => item.candidate.answer === 'want to');
    expect(phrase).toBeDefined();
    const adjacent = [
      scoredAt(shortText, 0, 0.4),
      {
        ...phrase!.candidate,
        selection: {
          model: EVIDENCE_SELECTOR_MODEL,
          pMiss: 0.4,
          reasons: [],
          features: {},
        },
      },
    ];
    const blocked = selectEvidenceClozeCandidates({
      ...selectionInput(shortText, adjacent, { targetHiddenWordRatio: 1 }),
      maxPerSentence: 8,
    });
    expect(blocked).toHaveLength(1);
  });

  it('uses exact phrase history before falling back to its constituent word history', () => {
    const text = 'I want to hear the story.';
    const phrase = collectEvidenceCandidates(text, tokenizeClozeText(text), {
      targetHiddenWordRatio: 0.5,
    }).find((item) => item.candidate.answer === 'want to');
    expect(phrase).toBeDefined();
    const features = extractEvidenceFeatures({
      text,
      candidate: phrase!.candidate,
      history: {
        'want to': { correctCount: 10, incorrectCount: 0, daysSinceLastAttempt: 0 },
        want: { correctCount: 0, incorrectCount: 4, daysSinceLastAttempt: 20 },
      },
    });
    expect(features.historyMiss).toBe(0);
    expect(features.historyForgetting).toBe(0);
  });

  it('filters proper names while retaining numeric candidates', () => {
    const text = 'Alice visited London with 12,500 books.';
    const candidates = collectEvidenceCandidates(text, tokenizeClozeText(text), {
      targetHiddenWordRatio: 1,
    });
    const answers = candidates.map((item) => item.candidate.answer);
    expect(answers).not.toContain('Alice');
    expect(answers).not.toContain('London');
    expect(answers).toContain('12,500');
  });

  it('uses median sentence rate for odd-sized groups without averaging adjacent values', () => {
    const text = 'We walk home. We run home. We fly home.';
    const tokens = tokenizeClozeText(text);
    const sentenceSpecs = [
      { startMs: 0, wordDurationMs: 1000 },
      { startMs: 5000, wordDurationMs: 1000 / 3 },
      { startMs: 8000, wordDurationMs: 2000 / 3 },
    ];
    const tokenOffsets = new Map<number, number>();
    const words = tokens.map((token) => {
      const sentenceOffset = tokenOffsets.get(token.sentenceIndex) ?? 0;
      tokenOffsets.set(token.sentenceIndex, sentenceOffset + 1);
      const spec = sentenceSpecs[token.sentenceIndex]!;
      const startMs = spec.startMs + sentenceOffset * spec.wordDurationMs;
      return {
        text: token.text,
        sourceStartOffset: token.start,
        sourceEndOffset: token.end,
        timeStartMs: startMs,
        timeEndMs: startMs + spec.wordDurationMs,
        status: 'aligned' as const,
        confidence: 0.9,
        evidence: ['test'],
      };
    });
    const runIndex = tokens.findIndex((token) => token.normalized === 'run');
    const features = extractEvidenceFeatures({
      text,
      candidate: candidateAt(text, runIndex),
      alignedWords: words,
      alignmentValid: true,
    });
    expect(features.localRate).toBeCloseTo(2 / 3, 2);
  });

  it('uses the displayed feature contributions as the logistic sum and reallocates missing groups', () => {
    const features = { compression: 0.5, frequency: 0.5, historyMiss: 0.5 };
    const contributions = Object.values(evidenceFeatureContributions(features));
    const baseline = scoreEvidenceFeatures({});
    const baselineLogit = Math.log(baseline / (1 - baseline));
    const expected =
      1 /
      (1 +
        Math.exp(-(baselineLogit + contributions.reduce((sum, value) => sum + (value ?? 0), 0))));
    expect(scoreEvidenceFeatures(features)).toBeCloseTo(expected, 12);

    const onlyVocabulary = scoreEvidenceFeatures({ frequency: 0.5 });
    const vocabularyAndZeroAudio = scoreEvidenceFeatures({ frequency: 0.5, compression: 0 });
    expect(onlyVocabulary).toBeGreaterThan(vocabularyAndZeroAudio);
    expect(scoreEvidenceFeatures(features)).toBeGreaterThan(0);
  });

  it('respects the hidden-word ratio budget', () => {
    const text = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet.';
    const candidates = tokenizeClozeText(text).map((_token, index) => scoredAt(text, index, 0.42));
    const selected = selectEvidenceClozeCandidates({
      ...selectionInput(text, candidates, { targetHiddenWordRatio: 0.3, maxBlanks: 9 }),
      maxPerSentence: 9,
    });
    expect(selected.length).toBeLessThanOrEqual(3);
    expect(
      selected.reduce((sum, candidate) => sum + candidate.hiddenWordCount, 0),
    ).toBeLessThanOrEqual(3);
  });

  it('respects maxBlanks independently from the hidden-word ratio', () => {
    const text = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet.';
    const candidates = tokenizeClozeText(text).map((_token, index) => scoredAt(text, index, 0.42));
    const selected = selectEvidenceClozeCandidates({
      ...selectionInput(text, candidates, { targetHiddenWordRatio: 1, maxBlanks: 1 }),
      maxPerSentence: 9,
    });
    expect(selected).toHaveLength(1);
  });

  it('never selects adjacent words as separate blanks', () => {
    const text = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet.';
    const candidates = tokenizeClozeText(text).map((_token, index) => scoredAt(text, index, 0.42));
    const selected = selectEvidenceClozeCandidates({
      ...selectionInput(text, candidates, { targetHiddenWordRatio: 1 }),
      maxPerSentence: 9,
    });
    for (let index = 1; index < selected.length; index += 1) {
      const previous = tokenizeClozeText(text).findIndex(
        (token) => token.start === selected[index - 1]!.startOffset,
      );
      const current = tokenizeClozeText(text).findIndex(
        (token) => token.start === selected[index]!.startOffset,
      );
      expect(current).toBeGreaterThan(previous + 1);
    }
  });

  it('caps blank count independently inside each sentence', () => {
    const twoSentences = 'alpha bravo charlie delta echo. Golf hotel india juliet kilo.';
    const sentenceCandidates = [0, 2, 5, 7].map((index) => scoredAt(twoSentences, index, 0.4));
    const bySentence = selectEvidenceClozeCandidates({
      ...selectionInput(twoSentences, sentenceCandidates, { targetHiddenWordRatio: 1 }),
      maxPerSentence: 1,
    });
    const sentenceIndexes = bySentence.map(
      (candidate) =>
        tokenizeClozeText(twoSentences).find((token) => token.start === candidate.startOffset)!
          .sentenceIndex,
    );
    expect(sentenceIndexes.filter((index) => index === 0)).toHaveLength(1);
    expect(sentenceIndexes.filter((index) => index === 1)).toHaveLength(1);
  });

  it('limits a repeated normalized word to two occurrences per exercise', () => {
    const text = 'alpha bravo alpha bravo alpha bravo alpha bravo alpha.';
    const candidates = [0, 2, 4, 6, 8].map((index) => scoredAt(text, index, 0.4));
    const selected = selectEvidenceClozeCandidates({
      ...selectionInput(text, candidates, { targetHiddenWordRatio: 1 }),
      maxPerSentence: 9,
    });
    expect(selected.filter((candidate) => candidate.answer.toLowerCase() === 'alpha')).toHaveLength(
      2,
    );
  });

  it.each([
    ['easy', [0.2, 0.28], [0.05, 0.9], [0.15, 0.35]],
    ['medium', [0.34, 0.49], [0.05, 0.9], [0.3, 0.55]],
    ['hard', [0.6, 0.74], [0.2, 0.95], [0.5, 0.8]],
  ] as const)(
    'selects candidates inside the %s miss-probability window first',
    (difficulty, insideProbabilities, outsideProbabilities, window) => {
      const text =
        'Alpha bravo charlie delta echo. Foxtrot golf hotel india juliet. Kilo lima mike november oscar. Papa quebec romeo sierra tango.';
      const candidates = [
        ...insideProbabilities.map((probability, index) => scoredAt(text, index * 5, probability)),
        ...outsideProbabilities.map((probability, index) =>
          scoredAt(text, (index + 2) * 5, probability),
        ),
      ];
      const selected = selectEvidenceClozeCandidates({
        ...selectionInput(
          text,
          candidates,
          { targetHiddenWordRatio: 1, maxBlanks: 2 },
          difficulty,
          undefined,
          'absolute-v1',
        ),
        maxPerSentence: 1,
      });
      expect(selected).toHaveLength(2);
      expect(
        selected.every((candidate) => {
          const probability = candidates.find((item) => item.startOffset === candidate.startOffset)!
            .selection.pMiss;
          return probability >= window[0] && probability <= window[1];
        }),
      ).toBe(true);
    },
  );

  it('breaks equal distance from the interval center by original position', () => {
    const text = 'Alpha bravo charlie delta echo. Golf hotel india juliet kilo.';
    const later = scoredAt(text, 5, 0.2);
    const earlier = scoredAt(text, 0, 0.3);
    const selected = selectEvidenceClozeCandidates({
      ...selectionInput(
        text,
        [later, earlier],
        { targetHiddenWordRatio: 1, maxBlanks: 1 },
        'easy',
        undefined,
        'absolute-v1',
      ),
      maxPerSentence: 1,
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]?.startOffset).toBe(earlier.startOffset);
  });

  it.each([
    ['easy', 0.25, 0.38, 0.05],
    ['medium', 0.425, 0.28, 0.8],
    ['hard', 0.65, 0.45, 0.95],
  ] as const)(
    'fills an undersupplied %s window with the nearest outside candidate',
    (difficulty, inWindow, nearest, farther) => {
      const text =
        'Alpha bravo charlie delta echo. Golf hotel india juliet kilo. Lima mike november oscar papa.';
      const candidates = [
        scoredAt(text, 0, inWindow),
        scoredAt(text, 5, nearest),
        scoredAt(text, 10, farther),
      ];
      const selected = selectEvidenceClozeCandidates({
        ...selectionInput(
          text,
          candidates,
          { targetHiddenWordRatio: 1, maxBlanks: 2 },
          difficulty,
          undefined,
          'absolute-v1',
        ),
        maxPerSentence: 1,
      });
      const probabilities = selected.map(
        (candidate) =>
          candidates.find((item) => item.startOffset === candidate.startOffset)!.selection.pMiss,
      );
      expect(selected).toHaveLength(2);
      expect(probabilities).toContain(inWindow);
      expect(probabilities).toContain(nearest);
    },
  );

  it('preserves optional selection metadata and continues accepting legacy candidates', () => {
    const text = 'We will review every answer.';
    const original = candidateAt(text, 1);
    const selection = {
      model: EVIDENCE_SELECTOR_MODEL,
      pMiss: 0.42,
      reasons: ['弱读', '你以前错过'],
      features: { compression: 0.8, historyMiss: 0.6 },
    };
    const withSelection = validateClozeCandidates(text, [{ ...original, selection }]);
    expect(withSelection.accepted[0]?.selection).toEqual(selection);

    const legacy = validateClozeCandidates(text, [original]);
    expect(legacy.accepted).toMatchObject([
      {
        startOffset: original.startOffset,
        answer: original.answer,
        hiddenWordCount: original.hiddenWordCount,
      },
    ]);
    expect(legacy.accepted[0]?.selection).toBeUndefined();
  });

  it.each([
    ['easy', 0.35],
    ['medium', 0.55],
    ['hard', 0.8],
  ] as const)(
    'selects the %s quantile band from the same candidate distribution',
    (difficulty, expectedMean) => {
      const firstWords = [
        'Alpha',
        'Foxtrot',
        'Kilo',
        'Papa',
        'Uniform',
        'Zulu',
        'Marble',
        'Falcon',
        'Ancient',
        'Daring',
        'Balance',
        'Curious',
        'Delight',
        'Energy',
        'Feather',
        'Galaxy',
        'Harbor',
        'Imagine',
        'Journey',
        'Kingdom',
      ];
      const text = firstWords.map((word) => `${word} bravo charlie delta echo.`).join(' ');
      const tokens = tokenizeClozeText(text);
      const candidates = Array.from({ length: 20 }, (_unused, sentenceIndex) =>
        scoredAt(text, sentenceIndex * 5, (sentenceIndex + 1) / 20),
      );
      const selected = selectEvidenceClozeCandidates({
        ...selectionInput(text, candidates, { targetHiddenWordRatio: 1, maxBlanks: 3 }, difficulty),
        maxPerSentence: 1,
      });
      const mean =
        selected.reduce(
          (sum, candidate) =>
            sum +
            candidates.find((item) => item.startOffset === candidate.startOffset)!.selection.pMiss,
          0,
        ) / selected.length;

      expect(selected).toHaveLength(3);
      expect(mean).toBeCloseTo(expectedMean, 6);
      expect(tokens).toHaveLength(100);
    },
  );

  it('uses rule candidates only as labeled fallback and preserves the shared blank constraints', () => {
    const text = 'alpha bravo charlie delta echo. alpha bravo charlie delta echo.';
    const tokens = tokenizeClozeText(text);
    const fallbackCandidates = [0, 5, 7, 9].map((tokenIndex) => ({
      ...candidateAt(text, tokenIndex),
      selection: {
        model: `${EVIDENCE_SELECTOR_MODEL}:rules-fallback-v1`,
        pMiss: scoreEvidenceFeatures({}),
        reasons: ['规则补位'],
        features: {},
      },
    }));
    const selected = selectEvidenceClozeCandidates({
      text,
      candidates: [scoredAt(text, 2, 0.4, {})],
      fallbackCandidates,
      options: { targetHiddenWordRatio: 1, maxBlanks: 3 },
      maxPerSentence: 2,
    });

    expect(selected.length).toBeLessThanOrEqual(3);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected).not.toContainEqual(expect.objectContaining({ startOffset: 12 }));
    expect(selected.every((candidate) => candidate.selection?.reasons.length)).toBe(true);
    const fallback = selected.filter(
      (candidate) => candidate.selection?.model === RULE_FALLBACK_SELECTOR_MODEL,
    );
    expect(fallback.length).toBeGreaterThan(0);
    expect(fallback.every((candidate) => candidate.selection?.features)).toBe(true);
    expect(
      fallback.every((candidate) => Object.keys(candidate.selection?.features ?? {}).length === 0),
    ).toBe(true);
    expect(fallback.every((candidate) => candidate.selection?.reasons.includes('规则补位'))).toBe(
      true,
    );
    for (let index = 1; index < selected.length; index += 1) {
      const before = tokens.findIndex((token) => token.start === selected[index - 1]!.startOffset);
      const current = tokens.findIndex((token) => token.start === selected[index]!.startOffset);
      expect(current).toBeGreaterThan(before + 1);
    }
  });

  it('prints the 250-sentence runtime with full word timing', () => {
    const sentence =
      'Curious travelers quickly explore bright gardens while gentle neighbors share fresh stories each evening.';
    const text = Array.from({ length: 250 }, () => sentence).join(' ');
    const words = alignedWords(text);
    const cpuStartedAt = process.threadCpuUsage();
    const startedAt = performance.now();
    const result = generateEvidenceClozes({
      text,
      options: { targetHiddenWordRatio: 0.2, maxBlanks: 500 },
      alignedWords: words,
      alignmentValid: true,
    });
    const wallMs = performance.now() - startedAt;
    const cpu = process.threadCpuUsage(cpuStartedAt);
    const threadCpuMs = (cpu.user + cpu.system) / 1000;
    console.info(
      `250-sentence evidence selector: wall=${wallMs.toFixed(1)} ms threadCPU=${threadCpuMs.toFixed(1)} ms`,
    );
    expect(result.candidates.length).toBeGreaterThan(0);
    // Full-suite file parallelism can contend for cache and memory bandwidth; this guards catastrophic regressions.
    // A standalone benchmark separately enforces the one-second wall-time target.
    expect(threadCpuMs).toBeLessThan(5000);
    expect(wallMs).toBeLessThan(10_000);
  });

  it('keeps generated candidates source-valid and returns model-versioned selection metadata', () => {
    const text = 'The right answer is usually easier to hear.';
    const result = generateEvidenceClozes({
      text,
      options: { targetHiddenWordRatio: 0.5, maxBlanks: 3 },
    });
    const accepted = validateClozeCandidates(text, result.candidates);
    expect(result.generator).toBe(EVIDENCE_SELECTOR_MODEL);
    expect(accepted.rejected).toEqual([]);
    expect(result.candidates.every((candidate) => candidate.selection?.model)).toBe(true);
    expect(
      result.candidates
        .filter((candidate) => candidate.selection?.model === RULE_FALLBACK_SELECTOR_MODEL)
        .every(
          (candidate) =>
            candidate.selection?.reasons.includes('规则补位') &&
            Object.keys(candidate.selection?.features ?? {}).length === 0,
        ),
    ).toBe(true);
    expect(
      result.candidates.every((candidate) =>
        Object.values(candidate.selection?.features ?? {}).every(
          (value) => Number.isFinite(value) && value >= 0 && value <= 1,
        ),
      ),
    ).toBe(true);
    expect(
      result.candidates
        .filter((candidate) => candidate.selection?.model === EVIDENCE_SELECTOR_MODEL)
        .every((candidate) => candidate.selection?.reasons.length),
    ).toBe(true);
    expect(scoreEvidenceFeatures({ frequency: 0.5 })).toBeGreaterThan(0);
  });

  it('keeps the absolute window selection under its own model version', () => {
    const text = 'The quick brown fox jumps over every fence.';
    const result = generateEvidenceClozes({
      text,
      options: { targetHiddenWordRatio: 0.5, maxBlanks: 3 },
      strategy: 'absolute-v1',
    });
    expect(result.generator).toBe(ABSOLUTE_EVIDENCE_SELECTOR_MODEL);
    expect(result.candidates.every((candidate) => candidate.selection?.model)).toBe(true);
  });
});
