import { describe, expect, it, vi } from 'vitest';
import type { StructuredGenerationRequest } from '@listening/providers';
import { InvalidModelClozes, ModelClozeGenerator } from './model-cloze-generator.js';

function modelGenerator(data: unknown) {
  const generateStructured = vi.fn(async (_request: StructuredGenerationRequest) => ({
    data,
    model: 'fixture-model',
    responseId: null,
    finishReason: 'stop',
    usage: null,
  }));
  return { generator: new ModelClozeGenerator({ generateStructured }), generateStructured };
}

function input(text: string) {
  return {
    text,
    options: {
      mode: 'vocabulary' as const,
      targetHiddenWordRatio: 0.3,
      weakTerms: ['look forward to'],
    },
  };
}

describe('model adapter for the common cloze port', () => {
  it('asks for exact answers and occurrence numbers, then derives UTF-16 ranges locally', async () => {
    const text = '🦉 We look forward to sunny days.';
    const { generator, generateStructured } = modelGenerator({
      candidates: [{ answer: 'look forward to', occurrence: 1 }],
    });

    const result = await generator.generate(input(text));

    expect(result).toEqual({
      generator: 'model-cloze-v3:fixture-model',
      candidates: [
        {
          startOffset: text.indexOf('look forward to'),
          endOffset: text.indexOf('look forward to') + 'look forward to'.length,
          answer: 'look forward to',
          hiddenWordCount: 3,
          reason: 'model',
        },
      ],
    });
    const request = generateStructured.mock.calls[0]![0];
    expect(JSON.parse(request.input)).toMatchObject({
      sourceText: text,
      weakTerms: ['look forward to'],
    });
    expect(request.instructions).toContain('30%');
    expect(request.instructions).toContain('at least 75%');
    expect(request.instructions).toContain('2–3 words');
    expect(request.instructions).toContain('{answer,occurrence}');
    expect(request.instructions).not.toContain('startOffset');
    expect(request.schema).toMatchObject({
      additionalProperties: false,
      properties: {
        candidates: {
          items: {
            required: ['answer', 'occurrence'],
            properties: {
              answer: { type: 'string', minLength: 1 },
              occurrence: { type: 'integer', minimum: 1 },
            },
          },
        },
      },
    });
  });

  it('locates multiple candidates copied from the source without model-computed offsets', async () => {
    const text = "🦉 I'm keeping clean, getting upset, and leaving things out.";
    const { generator } = modelGenerator({
      candidates: [
        { answer: 'keeping clean', occurrence: 1 },
        { answer: 'getting upset', occurrence: 1 },
        { answer: 'leaving things out', occurrence: 1 },
      ],
    });

    const result = await generator.generate(input(text));

    expect(
      result.candidates.map(({ answer, startOffset, endOffset, hiddenWordCount }) => ({
        answer,
        startOffset,
        endOffset,
        hiddenWordCount,
      })),
    ).toEqual([
      {
        answer: 'keeping clean',
        startOffset: text.indexOf('keeping clean'),
        endOffset: text.indexOf('keeping clean') + 'keeping clean'.length,
        hiddenWordCount: 2,
      },
      {
        answer: 'getting upset',
        startOffset: text.indexOf('getting upset'),
        endOffset: text.indexOf('getting upset') + 'getting upset'.length,
        hiddenWordCount: 2,
      },
      {
        answer: 'leaving things out',
        startOffset: text.indexOf('leaving things out'),
        endOffset: text.indexOf('leaving things out') + 'leaving things out'.length,
        hiddenWordCount: 3,
      },
    ]);
  });

  it('selects the requested exact occurrence when source wording repeats', async () => {
    const text = 'We go home. Later, we go home.';
    const { generator } = modelGenerator({
      candidates: [{ answer: 'go home', occurrence: 2 }],
    });

    const result = await generator.generate(input(text));

    expect(result.candidates[0]).toMatchObject({
      startOffset: text.lastIndexOf('go home'),
      endOffset: text.lastIndexOf('go home') + 'go home'.length,
      answer: 'go home',
      hiddenWordCount: 2,
    });
  });

  it('does not count matches embedded inside longer words as occurrences', async () => {
    const text = 'the he saw a catalog cat.';
    const { generator } = modelGenerator({
      candidates: [
        { answer: 'he', occurrence: 1 },
        { answer: 'cat', occurrence: 1 },
      ],
    });

    const result = await generator.generate(input(text));

    expect(result.candidates).toMatchObject([
      {
        startOffset: text.indexOf('he', text.indexOf('the') + 3),
        answer: 'he',
        hiddenWordCount: 1,
      },
      {
        startOffset: text.lastIndexOf('cat'),
        answer: 'cat',
        hiddenWordCount: 1,
      },
    ]);
  });

  it('keeps Unicode UTF-16 offsets and exact abbreviation spelling', async () => {
    const text = '🦉 Dr. Smith collected e.g. useful notes.';
    const { generator } = modelGenerator({
      candidates: [
        { answer: 'Dr.', occurrence: 1 },
        { answer: 'e.g.', occurrence: 1 },
      ],
    });

    const result = await generator.generate(input(text));

    expect(result.candidates).toMatchObject([
      {
        startOffset: text.indexOf('Dr.'),
        endOffset: text.indexOf('Dr.') + 'Dr.'.length,
        answer: 'Dr.',
        hiddenWordCount: 1,
      },
      {
        startOffset: text.indexOf('e.g.'),
        endOffset: text.indexOf('e.g.') + 'e.g.'.length,
        answer: 'e.g.',
        hiddenWordCount: 1,
      },
    ]);
  });

  it('allows a valid empty candidate set', async () => {
    const { generator } = modelGenerator({ candidates: [] });
    await expect(generator.generate(input('No useful targets here.'))).resolves.toEqual({
      generator: 'model-cloze-v3:fixture-model',
      candidates: [],
    });
  });

  it.each([
    ['fabricated answer', 'Cats are playing.', { candidates: [{ answer: 'Dogs', occurrence: 1 }] }],
    ['partial word', 'An owl arrived.', { candidates: [{ answer: 'wl', occurrence: 1 }] }],
    ['cross-sentence phrase', 'Go. Now.', { candidates: [{ answer: 'Go. Now', occurrence: 1 }] }],
    [
      'occurrence beyond the source',
      'We go home.',
      { candidates: [{ answer: 'go home', occurrence: 2 }] },
    ],
    ['zero occurrence', 'We go home.', { candidates: [{ answer: 'go home', occurrence: 0 }] }],
    [
      'non-integer occurrence',
      'We go home.',
      { candidates: [{ answer: 'go home', occurrence: 1.5 }] },
    ],
    [
      'offset fields from the old protocol',
      'Cats are playing.',
      { candidates: [{ answer: 'Cats', occurrence: 1, startOffset: 0, endOffset: 4 }] },
    ],
  ])('rejects %s instead of accepting a partial result', async (_label, text, data) => {
    const { generator } = modelGenerator(data);
    await expect(generator.generate(input(text))).rejects.toBeInstanceOf(InvalidModelClozes);
  });

  it('rejects the whole response when candidates overlap', async () => {
    const { generator } = modelGenerator({
      candidates: [
        { answer: 'keep things', occurrence: 1 },
        { answer: 'things', occurrence: 1 },
      ],
    });
    await expect(generator.generate(input('Keep things nearby.'))).rejects.toBeInstanceOf(
      InvalidModelClozes,
    );
  });
});
