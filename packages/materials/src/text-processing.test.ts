import { describe, expect, it } from 'vitest';
import type { TextProcessingConfig } from '@listening/contracts';
import { defaultTextProcessingConfig } from '@listening/contracts';
import type { ParsedDocument, ParsedTextSegment, SourceAnchor } from './types.js';
import { processTextDocument, splitClauseRanges } from './text-processing.js';

function makeDocument(
  text: string,
  timeStartMs: number | null = null,
  timeEndMs: number | null = null,
) {
  const id = 'text-processing-fixture';
  const chapterId = `${id}:chapter:0`;
  const paragraphId = `${id}:paragraph:0`;
  const sourceAnchor: SourceAnchor = {
    kind: 'paragraph',
    ordinal: 0,
    sourceId: null,
    pageNumber: null,
    href: null,
    startOffset: 0,
    endOffset: text.length,
  };
  const segment: ParsedTextSegment = {
    id: `${id}:segment:0`,
    chapterId,
    paragraphId,
    ordinal: 0,
    text,
    startOffset: 0,
    endOffset: text.length,
    timeStartMs,
    timeEndMs,
    alignmentStatus: timeStartMs !== null && timeEndMs !== null ? 'aligned' : 'unmatched',
    confidence: null,
    evidence: [],
    sourceAnchor,
  };
  return {
    schemaVersion: 1,
    id,
    format: 'text',
    filename: null,
    mimeType: 'text/plain',
    sourceUrl: null,
    title: null,
    originalText: text,
    text,
    chapters: [],
    paragraphs: [
      {
        id: paragraphId,
        chapterId,
        ordinal: 0,
        startOffset: 0,
        endOffset: text.length,
        sourceAnchor,
      },
    ],
    segments: [segment],
    warnings: [],
  } satisfies ParsedDocument;
}

function withSegmentRanges(
  text: string,
  ranges: Array<{
    start: number;
    end: number;
    paragraphId?: string;
    excludedFromExercises?: boolean;
    timeStartMs?: number | null;
    timeEndMs?: number | null;
  }>,
) {
  const document = makeDocument(text);
  const template = document.segments[0]!;
  document.segments = ranges.map((range, ordinal) => ({
    ...template,
    id: `${template.id}:${ordinal}`,
    ordinal,
    text: text.slice(range.start, range.end),
    startOffset: range.start,
    endOffset: range.end,
    paragraphId: range.paragraphId ?? template.paragraphId,
    timeStartMs: range.timeStartMs ?? null,
    timeEndMs: range.timeEndMs ?? null,
    alignmentStatus: range.timeStartMs != null && range.timeEndMs != null ? 'aligned' : 'unmatched',
    excludedFromExercises: range.excludedFromExercises ?? false,
  }));
  return document;
}

function config(overrides: Partial<TextProcessingConfig> = {}): TextProcessingConfig {
  return { schemaVersion: 1, version: 1, splitOnCommas: false, rules: [], ...overrides };
}

describe('processTextDocument', () => {
  it('extracts speaker headers as excluded metadata without changing source text or offsets', () => {
    const document = makeDocument('Mia / Canada\nWelcome, learners.', 200, 2_000);
    const sourceText = document.text;
    const result = processTextDocument(document, defaultTextProcessingConfig, {
      split: false,
      alignment: {
        documentId: document.id,
        words: [],
        segments: [
          {
            segmentId: document.segments[0]!.id,
            sourceStartOffset: 0,
            sourceEndOffset: document.text.length,
            timeStartMs: 1_000,
            timeEndMs: 3_000,
            status: 'aligned',
            confidence: 0.85,
            evidence: ['subtitle-range'],
          },
        ],
      },
    });

    expect(result.text).toBe(sourceText);
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]).toMatchObject({
      text: 'Mia / Canada',
      startOffset: 0,
      endOffset: 'Mia / Canada'.length,
      metadata: {
        key: 'speaker',
        value: 'Mia / Canada',
        ruleId: 'speaker-heading',
        ruleVersion: 1,
      },
      excludedFromExercises: true,
    });
    expect(result.segments[1]).toMatchObject({
      text: 'Welcome, learners.',
      startOffset: document.text.indexOf('Welcome'),
      endOffset: document.text.length,
      excludedFromExercises: false,
      timeStartMs: 1_000,
      timeEndMs: 3_000,
    });
  });

  it('supports document-start prefix and leading-line rules, then remains idempotent', () => {
    const document = makeDocument('SHOW OPEN\nEpisode 4\nBody text.');
    const rules: TextProcessingConfig['rules'] = [
      {
        id: 'opening',
        name: 'Opening label',
        enabled: true,
        scope: 'document_start',
        match: { type: 'prefix', text: 'SHOW OPEN' },
        metadataKey: 'program',
      },
      {
        id: 'episode-lines',
        name: 'Episode heading',
        enabled: true,
        scope: 'document_start',
        match: { type: 'leading_lines', lineCount: 1, text: 'Episode' },
        metadataKey: 'episode',
      },
    ];
    const settings = config({ rules });
    const first = processTextDocument(document, settings, { split: false });
    const second = processTextDocument(first, settings, { split: false });

    expect(first.text).toBe(document.text);
    expect(first.segments.filter((segment) => segment.excludedFromExercises)).toMatchObject([
      { text: 'SHOW OPEN', metadata: { key: 'program', value: 'SHOW OPEN' } },
      { text: 'Episode 4', metadata: { key: 'episode', value: 'Episode 4' } },
    ]);
    expect(first.segments.at(-1)?.text).toBe('Body text.');
    expect(second.segments).toEqual(first.segments);
  });

  it('keeps short comma phrases intact and splits complete sentences including abbreviations', () => {
    const text =
      'We paid 1,000; then left, quickly. Version 3.14 works. Dr. Smith arrived. Mr. Brown left!';
    expect(splitClauseRanges(text).map((range) => text.slice(range.start, range.end))).toEqual([
      'We paid 1,000; then left, quickly.',
      'Version 3.14 works.',
      'Dr. Smith arrived.',
      'Mr. Brown left!',
    ]);
    expect(
      splitClauseRanges('You know,\nit is fine.').map((range) =>
        'You know,\nit is fine.'.slice(range.start, range.end),
      ),
    ).toEqual(['You know,\nit is fine.']);
    expect(splitClauseRanges('   ')).toEqual([]);
  });

  it('groups long sentence commas near the word threshold without hard word cuts', () => {
    const long =
      'You know, we started early and walked through the crowded city center before breakfast, then we gathered our friends near the station and decided to continue our journey through the old town.';
    const groups = splitClauseRanges(long, { maxSentenceWords: 10 }).map((range) =>
      long.slice(range.start, range.end),
    );
    expect(groups.length).toBeGreaterThan(1);
    expect(groups[0]).not.toBe('You know,');
    expect(groups.join(' ')).toContain('You know, we started');
    const unbroken = 'This sentence has many words but no comma and must remain whole.';
    expect(
      splitClauseRanges(unbroken, { maxSentenceWords: 4 }).map((range) =>
        unbroken.slice(range.start, range.end),
      ),
    ).toEqual([unbroken]);
    expect(splitClauseRanges(long, { maxSentenceWords: 10, splitOnCommas: false })).toHaveLength(1);
  });

  it('uses existing word bounds for split clauses and never interpolates missing bounds', () => {
    const document = makeDocument('One, two.');
    const oneStart = document.text.indexOf('One');
    const twoStart = document.text.indexOf('two');
    const alignment = {
      documentId: document.id,
      words: [
        {
          text: 'One',
          sourceStartOffset: oneStart,
          sourceEndOffset: oneStart + 3,
          timeStartMs: 100,
          timeEndMs: 200,
          status: 'aligned' as const,
          confidence: 0.9,
          evidence: ['fixture'],
        },
        {
          text: 'two',
          sourceStartOffset: twoStart,
          sourceEndOffset: twoStart + 3,
          timeStartMs: 300,
          timeEndMs: 450,
          status: 'aligned' as const,
          confidence: 0.8,
          evidence: ['fixture'],
        },
      ],
      segments: [],
    };

    const aligned = processTextDocument(
      document,
      config({ splitOnCommas: true, maxSentenceWords: 1 }),
      { alignment },
    );
    expect(
      aligned.segments.map((segment) => [segment.text, segment.timeStartMs, segment.timeEndMs]),
    ).toEqual([
      ['One,', 100, 200],
      ['two.', 300, 450],
    ]);

    const withoutWordTimes = processTextDocument(
      document,
      config({ splitOnCommas: true, maxSentenceWords: 1 }),
    );
    expect(
      withoutWordTimes.segments.map((segment) => [segment.timeStartMs, segment.timeEndMs]),
    ).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  it('uses aligned segment time for an unchanged range even when there are no aligned words', () => {
    const document = makeDocument('A full subtitle sentence.');
    const result = processTextDocument(document, config(), {
      alignment: {
        documentId: document.id,
        words: [],
        segments: [
          {
            segmentId: document.segments[0]!.id,
            sourceStartOffset: 0,
            sourceEndOffset: document.text.length,
            timeStartMs: 1_250,
            timeEndMs: 3_750,
            status: 'aligned',
            confidence: 0.7,
            evidence: ['coarse-alignment'],
          },
        ],
      },
    });

    expect(result.segments[0]).toMatchObject({
      timeStartMs: 1_250,
      timeEndMs: 3_750,
      alignmentStatus: 'aligned',
      confidence: 0.7,
      evidence: ['coarse-alignment'],
    });
  });

  it('does not split across a protected phrase and still extracts metadata inside a protected range', () => {
    const text = 'Mia / Canada\nOne, two, three.';
    const document = makeDocument(text);
    const result = processTextDocument(document, defaultTextProcessingConfig, {
      split: true,
      protectedRanges: [{ startOffset: 0, endOffset: 'Mia / Canada'.length }],
    });
    expect(result.segments[0]?.metadata?.value).toBe('Mia / Canada');

    const firstComma = text.indexOf(',');
    const secondComma = text.indexOf(',', firstComma + 1);
    const splitResult = processTextDocument(
      document,
      { ...defaultTextProcessingConfig, maxSentenceWords: 1 },
      { protectedRanges: [{ startOffset: firstComma, endOffset: secondComma + 1 }] },
    );
    expect(
      splitResult.segments
        .filter((segment) => !segment.excludedFromExercises)
        .map((segment) => segment.text),
    ).toEqual(['One, two,', 'three.']);
    expect(splitResult.warnings.map((warning) => warning.code)).toContain(
      'text_processing_protected_split_skipped',
    );
  });

  it('preserves original timing when clause splitting is disabled', () => {
    const document = makeDocument('Keep this intact.', 800, 2_000);
    const result = processTextDocument(document, config({ splitOnCommas: true }), { split: false });
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]).toMatchObject({
      text: 'Keep this intact.',
      timeStartMs: 800,
      timeEndMs: 2_000,
      alignmentStatus: 'aligned',
    });
  });

  it('merges old comma fragments across a soft line break and combines trusted boundary times', () => {
    const text = 'You know,\nit is fine.';
    const lineBreak = text.indexOf('\n');
    const document = withSegmentRanges(text, [
      { start: 0, end: lineBreak, timeStartMs: 100, timeEndMs: 500 },
      { start: lineBreak + 1, end: text.length, timeStartMs: 600, timeEndMs: 1_200 },
    ]);
    const result = processTextDocument(document, config({ splitOnCommas: false }));

    expect(result.text).toBe(text);
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]).toMatchObject({
      text,
      startOffset: 0,
      endOffset: text.length,
      timeStartMs: 100,
      timeEndMs: 1_200,
      alignmentStatus: 'aligned',
    });
  });

  it('keeps original full-sentence segment times and respects excluded and paragraph boundaries', () => {
    const sentences = 'First sentence. Second sentence.';
    const sentenceEnd = sentences.indexOf('.') + 1;
    const complete = withSegmentRanges(sentences, [
      { start: 0, end: sentenceEnd, timeStartMs: 100, timeEndMs: 400 },
      { start: sentenceEnd + 1, end: sentences.length, timeStartMs: 500, timeEndMs: 900 },
    ]);
    const processed = processTextDocument(complete, config({ splitOnCommas: false }));
    expect(
      processed.segments.map((segment) => [segment.text, segment.timeStartMs, segment.timeEndMs]),
    ).toEqual([
      ['First sentence.', 100, 400],
      ['Second sentence.', 500, 900],
    ]);

    const soft = 'You know, it is fine.';
    const comma = soft.indexOf(',') + 1;
    const excluded = withSegmentRanges(soft, [
      { start: 0, end: comma, excludedFromExercises: true },
      { start: comma + 1, end: soft.length },
    ]);
    expect(processTextDocument(excluded, config({ splitOnCommas: false })).segments).toHaveLength(
      2,
    );

    const paragraphs = withSegmentRanges(soft, [
      { start: 0, end: comma, paragraphId: 'p1' },
      { start: comma + 1, end: soft.length, paragraphId: 'p2' },
    ]);
    expect(processTextDocument(paragraphs, config({ splitOnCommas: false })).segments).toHaveLength(
      2,
    );
  });

  it('does not merge sources when the caller disables segmentation', () => {
    const text = 'You know, it is fine.';
    const comma = text.indexOf(',') + 1;
    const document = withSegmentRanges(text, [
      { start: 0, end: comma },
      { start: comma + 1, end: text.length },
    ]);
    const result = processTextDocument(document, config({ splitOnCommas: false }), {
      split: false,
    });
    expect(result.segments.map((segment) => segment.text)).toEqual(['You know,', 'it is fine.']);
  });
});
