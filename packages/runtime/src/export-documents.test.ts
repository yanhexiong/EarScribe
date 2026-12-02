import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import JSZip from 'jszip';
import type { ShelfExportOptions } from '@listening/contracts';
import type { ExportPart, ExportSentence } from './shelf-export-plan.js';
import { buildHandoutBody } from './export-docx-content.js';
import { makeHandoutDocx } from './export-documents.js';

const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

it('writes navigable daily headings, passage breaks, continuous answers and a page field', async () => {
  const sentences = [
    sentence(1, 'unit-a', 'Unit A', ['Chapter A'], 0),
    sentence(2, 'unit-a', 'Unit A', ['Chapter A'], 500),
    sentence(3, 'unit-a', 'Unit A', ['Chapter A'], 2300),
    ...Array.from({ length: 9 }, (_, index) =>
      sentence(index + 4, 'unit-b', 'Unit B', ['Chapter B'], 4000 + index * 500),
    ),
  ];
  const parts: ExportPart[] = [
    {
      index: 1,
      title: '第 1 天',
      sectionPath: [],
      sectionPaths: [['Chapter A'], ['Chapter B']],
      entryIds: ['unit-a', 'unit-b'],
      mode: 'cloze',
      sentenceCount: sentences.length,
      translatedCount: sentences.length,
      blankCount: sentences.length,
      sourceDurationMs: 5000,
      audioDurationMs: 5000,
      audioFileName: '01-day.mp3',
      sentences,
    },
  ];
  const docx = await makeHandoutDocx(options(), parts);
  const zip = await JSZip.loadAsync(docx);
  const document = new JSDOM(await zip.file('word/document.xml')!.async('string'), {
    contentType: 'text/xml',
  }).window.document;
  const styles = new JSDOM(await zip.file('word/styles.xml')!.async('string'), {
    contentType: 'text/xml',
  }).window.document;
  const paragraphs = [...document.getElementsByTagNameNS(wordNs, 'p')];
  const headingRows = paragraphs.flatMap((paragraph) => {
    const style = paragraph.getElementsByTagNameNS(wordNs, 'pStyle')[0];
    return style
      ? [{ level: style.getAttributeNS(wordNs, 'val'), text: paragraph.textContent }]
      : [];
  });
  expect(
    headingRows.filter((heading) => heading.level === 'Heading1').map((item) => item.text),
  ).toEqual(['目录', '第 1 天', '答案', '第 1 天 · 答案']);
  expect(
    headingRows.filter((heading) => heading.level === 'Heading2').map((item) => item.text),
  ).toEqual(['Chapter A', 'Chapter B', 'Chapter A', 'Chapter B']);
  expect(
    headingRows.filter((heading) => heading.level === 'Heading3').map((item) => item.text),
  ).toEqual(['Unit A', 'Unit B', 'Unit A', 'Unit B']);
  const passageParagraphs = paragraphs.filter((paragraph) => paragraph.textContent?.includes('（'));
  expect(passageParagraphs).toHaveLength(2);
  expect(document.documentElement.textContent).toContain('第 1 天：Chapter A → Chapter B');
  const promptNumbers = [
    ...document.documentElement.textContent!.matchAll(/（(\d+)）________/gu),
  ].map((match) => Number(match[1]));
  const answerNumbers = paragraphs.flatMap((paragraph) => {
    const match = /^(\d+)\. answer-(\d+)$/u.exec(paragraph.textContent ?? '');
    return match ? [[Number(match[1]), Number(match[2])]] : [];
  });
  expect(promptNumbers).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
  expect(answerNumbers).toEqual(Array.from({ length: 12 }, (_, index) => [index + 1, index + 1]));
  const firstPassageIndex = passageParagraphs.findIndex((paragraph) =>
    paragraph.textContent?.includes('（1）________'),
  );
  expect(passageParagraphs[firstPassageIndex]?.textContent).toContain('（3）________');
  const firstEnglishParagraphIndex = paragraphs.indexOf(passageParagraphs[firstPassageIndex]!);
  expect(paragraphs[firstEnglishParagraphIndex + 1]?.textContent).toBe('译文-1译文-2译文-3');
  const headingPosition = await zip
    .file('word/document.xml')!
    .async('string')
    .then((xml) => xml.indexOf('<w:t xml:space="preserve">答案</w:t>'));
  const lastPromptPosition = await zip
    .file('word/document.xml')!
    .async('string')
    .then((xml) => xml.lastIndexOf('（12）________'));
  expect(headingPosition).toBeGreaterThan(lastPromptPosition);
  for (const level of [0, 1, 2]) {
    const style = [...styles.getElementsByTagNameNS(wordNs, 'style')].find(
      (item) => item.getAttributeNS(wordNs, 'styleId') === `Heading${level + 1}`,
    );
    expect(
      style?.getElementsByTagNameNS(wordNs, 'outlineLvl')[0]?.getAttributeNS(wordNs, 'val'),
    ).toBe(String(level));
  }
  const footer = new JSDOM(await zip.file('word/footer1.xml')!.async('string'), {
    contentType: 'text/xml',
  }).window.document;
  expect(footer.getElementsByTagNameNS(wordNs, 'instrText')[0]?.textContent?.trim()).toBe('PAGE');
  expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toContain(
    'Target="footer1.xml"',
  );
  expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('/word/footer1.xml');
  expect(await zip.file('word/document.xml')!.async('string')).toContain(
    '<w:footerReference w:type="default" r:id="rId2"/>',
  );
});

it('waits for a sentence end after eight fragments before starting a new passage', () => {
  const sentences = Array.from({ length: 10 }, (_, index) =>
    sentence(
      index + 1,
      'unit-a',
      'Unit A',
      ['Chapter A'],
      index * 500,
      index === 8 ? 'which is cool, but now it works!」' : `fragment-${index + 1}`,
    ),
  );

  expect(passageGroups(sentences)).toEqual([Array.from({ length: 9 }, (_, i) => i + 1), [10]]);
});

it.each([
  ['.', '"'],
  ['?', '”'],
  ['!', '）'],
  ['…', '』'],
  ['…', ']'],
  ['?', '}'],
])('recognizes sentence punctuation %s before closing %s', (punctuation, closing) => {
  const sentences = Array.from({ length: 9 }, (_, index) =>
    sentence(
      index + 1,
      'unit-a',
      'Unit A',
      ['Chapter A'],
      index * 500,
      index === 7 ? `That ends${punctuation}${closing}` : `fragment-${index + 1}`,
    ),
  );

  expect(passageGroups(sentences)).toEqual([Array.from({ length: 8 }, (_, i) => i + 1), [9]]);
});

it('forces a passage break only after more than sixteen nonterminating fragments', () => {
  const makeFragments = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      sentence(index + 1, 'unit-a', 'Unit A', ['Chapter A'], index * 500),
    );

  expect(passageGroups(makeFragments(16))).toEqual([Array.from({ length: 16 }, (_, i) => i + 1)]);
  expect(passageGroups(makeFragments(18))).toEqual([
    Array.from({ length: 17 }, (_, i) => i + 1),
    [18],
  ]);
});

it('ignores a long pause after an unfinished fragment and honors one after sentence end', () => {
  const sentences = [
    sentence(1, 'unit-a', 'Unit A', ['Chapter A'], 0, 'which is cool, but'),
    sentence(2, 'unit-a', 'Unit A', ['Chapter A'], 4000, 'it remains useful.'),
    sentence(3, 'unit-a', 'Unit A', ['Chapter A'], 8000, 'The next thought starts.'),
  ];

  expect(passageGroups(sentences)).toEqual([[1, 2], [3]]);
});

it('keeps unit boundaries when the preceding fragment is unfinished', () => {
  const sentences = [
    sentence(1, 'unit-a', 'Unit A', ['Chapter A'], 0, 'which is cool, but'),
    sentence(2, 'unit-b', 'Unit B', ['Chapter B'], 500, 'the next unit starts'),
  ];

  expect(passageGroups(sentences)).toEqual([[1], [2]]);
});

function options(): ShelfExportOptions {
  return {
    entryIds: ['unit-a', 'unit-b'],
    mode: 'cloze',
    missingExercise: 'sentence',
    split: { kind: 'daily', minutesPerDay: 30, crossSections: true },
    audio: { pauseSeconds: 0, repeat: 1, speed: 1, includeOriginal: false, sentenceClips: false },
    document: {
      format: 'docx',
      title: 'Transcript',
      answers: 'appendix',
      includeTranscript: true,
      layout: 'passage',
    },
    translation: { include: 'handout', missing: 'blank', layout: 'interleaved' },
  };
}

function sentence(
  index: number,
  entryId: string,
  unitTitle: string,
  sectionPath: string[],
  startMs: number,
  text = `sentence-${index}`,
): ExportSentence {
  return {
    segment: {
      id: `segment-${index}`,
      revisionId: 'revision',
      ordinal: index,
      text,
      textStartOffset: 0,
      textEndOffset: text.length,
      timeStartMs: startMs,
      timeEndMs: startMs + 300,
      alignmentStatus: 'manual',
      excludedFromExercises: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    mediaId: 'media',
    entryId,
    sectionPath,
    unitTitle,
    translation: `译文-${index}`,
    blanks: [
      {
        id: `blank-${index}`,
        exerciseVersionId: 'exercise',
        segmentId: `segment-${index}`,
        startOffset: 0,
        endOffset: text.length,
        answer: `answer-${index}`,
        acceptedAnswers: [],
        targetLemma: null,
        partOfSpeechHint: 'unknown',
        metadataSource: null,
      },
    ],
    mode: 'cloze',
  };
}

function passageGroups(sentences: ExportSentence[]): number[][] {
  const part: ExportPart = {
    index: 1,
    title: '第 1 天',
    sectionPath: [],
    sectionPaths: [['Chapter A']],
    entryIds: [...new Set(sentences.map((item) => item.entryId))],
    mode: 'cloze',
    sentenceCount: sentences.length,
    translatedCount: 0,
    blankCount: sentences.length,
    sourceDurationMs: 0,
    audioDurationMs: 0,
    audioFileName: 'day.mp3',
    sentences,
  };
  const body = buildHandoutBody(options(), [part], false);
  return [...body.matchAll(/<w:t xml:space="preserve">([^<]+)<\/w:t>/gu)].flatMap((match) => {
    const numbers = [...match[1]!.matchAll(/（(\d+)）________/gu)].map((item) => Number(item[1]));
    return numbers.length ? [numbers] : [];
  });
}
