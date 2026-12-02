import { describe, expect, it } from 'vitest';
import {
  createDefaultAudioTextAligner,
  createDefaultTextParser,
  generateRuleClozes,
  matchTimedTranscription,
  parsePlainText,
  parseSrt,
  parseVtt,
  validateClozeCandidates,
} from './index.js';
import { splitSourceChinese } from '@listening/contracts';

describe('transcript parsers', () => {
  it('detects pasted SRT and WebVTT without filenames while preserving explicit plain text', async () => {
    const parser = createDefaultTextParser();
    const srt = '1\r\n00:00:01,000 --> 00:00:03,500\r\nWe have two dogs.\r\n';
    const vtt = '\uFEFFWEBVTT\n\n00:00:01.000 --> 00:00:03.500\nWe have two dogs.\n';
    for (const content of [srt, vtt]) {
      const parsed = await parser.parse({ format: 'auto', content });
      expect(parsed.text).toBe('We have two dogs.');
      expect(parsed.segments[0]).toMatchObject({ timeStartMs: 1000, timeEndMs: 3500 });
    }
    expect((await parser.parse({ format: 'text', content: srt })).text).toContain('-->');
    expect(
      (await parser.parse({ format: 'auto', content: 'We meet at 12:30, every day.' })).format,
    ).toBe('text');
  });
  it('keeps plain-text UTF-16 offsets and never invents time ranges', () => {
    const source = '  First 🦉 line.\n\nSecond paragraph.  ';
    const parsed = parsePlainText(source);

    expect(parsed.segments).toHaveLength(2);
    expect(
      source.slice(parsed.segments[0]!.textStartOffset, parsed.segments[0]!.textEndOffset),
    ).toBe('First 🦉 line.');
    expect(parsed.segments[1]).toMatchObject({
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'unmatched',
    });
  });

  it('uses the subtitle parser while marking overlapping cue times for review', () => {
    const parsed = parseSrt(
      [
        '1',
        '00:00:00,000 --> 00:00:02,000',
        'One cue.',
        '',
        '2',
        '00:00:01,500 --> 00:00:03,000',
        'Overlapping cue.',
      ].join('\n'),
    );

    expect(parsed.segments.map((segment) => segment.alignmentStatus)).toEqual([
      'needs_review',
      'needs_review',
    ]);
    expect(parsed.segments[0]).toMatchObject({ timeStartMs: 0, timeEndMs: 2000 });
    expect(parsed.issues.some((entry) => entry.code === 'overlapping_cues')).toBe(true);
  });

  it('parses a bilingual SRT cue with English and a second Chinese line intact for domain cleanup', () => {
    const parsed = parseSrt(['1', '00:00:00,000 --> 00:00:01,000', 'Yeah.', '对。'].join('\n'));
    expect(parsed.segments).toHaveLength(1);
    expect(parsed.segments[0]?.text).toBe('Yeah.\n对。');
    expect(splitSourceChinese(parsed.segments[0]!.text)).toEqual({
      english: 'Yeah.',
      chinese: '对。',
    });
  });

  it('accepts WebVTT settings without treating them as part of the cue text', () => {
    const parsed = parseVtt(
      [
        'WEBVTT',
        '',
        'cue-1',
        '00:00:01.000 --> 00:00:02.500 align:start',
        '<v Narrator>Hello &amp; welcome.</v>',
      ].join('\n'),
    );
    expect(parsed.text).toBe('Hello & welcome.');
    expect(parsed.segments[0]).toMatchObject({
      timeStartMs: 1000,
      timeEndMs: 2500,
      alignmentStatus: 'aligned',
    });
  });

  it('parses bilingual ASS / SSA dialogue lines and strips style overrides before source cleanup', async () => {
    const parser = createDefaultTextParser();
    const content = [
      '[Script Info]',
      'Title: bilingual fixture',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,Yeah.\\N对。',
    ].join('\n');
    const parsed = await parser.parse({ format: 'auto', filename: 'sample.ass', content });
    expect(parsed.format).toBe('ass');
    expect(parsed.segments).toHaveLength(1);
    expect(parsed.segments[0]).toMatchObject({
      text: 'Yeah.\n对。',
      timeStartMs: 1000,
      timeEndMs: 2500,
    });
    expect(splitSourceChinese(parsed.segments[0]!.text)).toEqual({
      english: 'Yeah.',
      chinese: '对。',
    });

    const ssa = await parser.parse({
      format: 'auto',
      filename: 'sample.ssa',
      content: content.replace('Yeah.\\N对。', '{\\i1}Yeah.\\N对。{\\i0}'),
    });
    expect(ssa.segments[0]?.text).toBe('Yeah.\n对。');
  });

  it('keeps malformed subtitle text available without assigning fake times', () => {
    const parsed = parseSrt('1\nnot-a-time\nKeep this line.');
    expect(parsed.text).toContain('Keep this line.');
    expect(parsed.segments[0]).toMatchObject({
      timeStartMs: null,
      timeEndMs: null,
      alignmentStatus: 'needs_review',
    });
    expect(parsed.issues).toHaveLength(1);
  });
});

describe('universal text parser', () => {
  it('selects the requested HTML content root and returns serializable anchors and offsets', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({
      format: 'auto',
      filename: 'lesson.html',
      contentSelector: '.transcript',
      content:
        '<html><head><title>Lesson</title></head><body><nav><p>Menu words</p></nav><main><div class="transcript"><h1>Chapter One</h1><p>Keep this sentence.</p></div></main></body></html>',
    });

    expect(document).toMatchObject({ schemaVersion: 1, format: 'html', title: 'Chapter One' });
    expect(document.text).toBe('Chapter One\n\nKeep this sentence.');
    expect(document.text).not.toContain('Menu words');
    expect(document.segments[1]!.sourceAnchor.kind).toBe('html_element');
    expect(
      document.text.slice(document.segments[1]!.startOffset, document.segments[1]!.endOffset),
    ).toBe(document.segments[1]!.text);
    expect(JSON.parse(JSON.stringify(document))).toEqual(document);
  });

  it('preserves generic HTML line breaks between speaker labels and utterances', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({
      format: 'html',
      contentSelector: '#transcript',
      content:
        '<main><div id="transcript"><p><strong>Warren / Canada</strong><br />Yeah, I try to keep things clean.</p><p><strong>Gareth / England</strong><br>Yeah, I procrastinate.</p></div></main>',
    });

    expect(document.segments.map((segment) => segment.text)).toEqual([
      'Warren / Canada\nYeah, I try to keep things clean.',
      'Gareth / England\nYeah, I procrastinate.',
    ]);
    expect(document.text).not.toContain('CanadaYeah');
  });

  it('reads all non-nested content roots and excludes configured quiz and notes descendants', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({
      format: 'html',
      contentSelector: '#empty, .dialogue-root, .dialogue-root p',
      contentExcludeSelectors: ['.notes_box', '.quiz'],
      content:
        '<main><div id="empty"></div><section><div class="dialogue-root"><p><strong>Warren / Canada</strong><br />First dialogue turn.</p><div class="notes_box"><p>Vocabulary notes must not be included.</p></div></div><div class="dialogue-root"><p><strong>Gareth / England</strong><br />Second dialogue turn.</p><div class="quiz"><p>Quiz prompt must not be included.</p></div></div></section></main>',
    });

    expect(document.segments.map((segment) => segment.text)).toEqual([
      'Warren / Canada\nFirst dialogue turn.',
      'Gareth / England\nSecond dialogue turn.',
    ]);
    expect(document.text).not.toContain('Vocabulary notes');
    expect(document.text).not.toContain('Quiz prompt');
  });

  it('keeps plain-text and paragraph roots beside roots with structured descendants', async () => {
    const document = await createDefaultTextParser().parse({
      format: 'html',
      contentSelector: '#plain-root, #paragraph-root, #section-root',
      content:
        '<main><div id="plain-root">Plain text from a separate selected root.</div><p id="paragraph-root"><strong>Speaker / Region</strong><br />A selected paragraph root.</p><section id="section-root"><p>A structured paragraph from a later root.</p></section></main>',
    });

    expect(document.segments.map((segment) => segment.text)).toEqual([
      'Plain text from a separate selected root.',
      'Speaker / Region\nA selected paragraph root.',
      'A structured paragraph from a later root.',
    ]);
    expect(document.segments.map((segment) => segment.sourceAnchor.sourceId)).toEqual([
      'body-text',
      'p',
      'p',
    ]);
    expect(document.warnings.some((warning) => warning.code === 'html_fallback_extraction')).toBe(
      true,
    );
  });

  it('extracts a generated text PDF without writing files', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({
      format: 'pdf',
      filename: 'sample.pdf',
      content: makePdf('Synthetic PDF transcript.'),
    });
    expect(document.text).toContain('Synthetic PDF transcript.');
    expect(document.segments[0]?.sourceAnchor).toMatchObject({ kind: 'pdf_page', pageNumber: 1 });
    expect(document.warnings.some((warning) => warning.code === 'pdf_reading_order')).toBe(true);
  });

  it('extracts only the requested passage pages and omits matching page-number footers', async () => {
    const parser = createDefaultTextParser();
    const content = makePdf(
      'Exam directions.',
      'The town library backs onto a park.',
      'Exam questions.',
    );
    const document = await parser.parse({
      format: 'pdf',
      content,
      pdfPages: { start: 2, end: 2, omitNumericFooters: true },
    });
    expect(document.text).toBe('The town library backs onto a park.');
    expect(document.segments[0].sourceAnchor.pageNumber).toBe(2);
    await expect(
      parser.parse({
        format: 'pdf',
        content,
        pdfPages: { start: 2, end: 4 },
      }),
    ).rejects.toMatchObject({ code: 'invalid_document' });
  });

  it('removes a printed footer that comes before speech and preserves a matching spoken number', async () => {
    const parser = createDefaultTextParser();
    const content = makePdf([
      { text: '1', y: 30 },
      { text: 'How many tickets did you buy?', y: 720 },
      { text: '1', y: 650 },
    ]);
    const document = await parser.parse({
      format: 'pdf',
      content,
      pdfPages: { start: 1, end: 1, omitNumericFooters: true },
    });
    expect(document.segments.map((segment) => segment.text)).toEqual([
      'How many tickets did you buy?',
      '1',
    ]);
  });

  it('removes only a complete sequence of known PDF headings at the start of the text', async () => {
    const parser = createDefaultTextParser();
    const content = makePdf([
      { text: 'Sample Listening Exercise', y: 720 },
      { text: 'Tapescript', y: 670 },
      { text: 'Someone said: what should we name this document?', y: 620 },
      { text: 'Tapescript', y: 570 },
    ]);
    const cleaned = await parser.parse({
      format: 'pdf',
      content,
      omitPdfLeadingHeadings: ['Sample Listening Exercise', 'Tapescript'],
    });
    expect(cleaned.segments.map((segment) => segment.text)).toEqual([
      'Someone said: what should we name this document?',
      'Tapescript',
    ]);
    const changed = await parser.parse({
      format: 'pdf',
      content,
      omitPdfLeadingHeadings: ['Sample Listening Exercise', 'Recording Transcript'],
    });
    expect(changed.segments.map((segment) => segment.text)).toEqual([
      'Sample Listening Exercise',
      'Tapescript',
      'Someone said: what should we name this document?',
      'Tapescript',
    ]);
  });

  it('uses the EPUB package spine order and rejects archive traversal', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({ format: 'epub', content: await makeEpub(false) });
    expect(document.chapters.map((chapter) => chapter.title)).toEqual([
      'First chapter',
      'Second chapter',
    ]);
    expect(document.text.indexOf('first ordered text')).toBeLessThan(
      document.text.indexOf('second ordered text'),
    );
    expect(document.segments[0]?.sourceAnchor.kind).toBe('epub_spine_item');
    await expect(
      parser.parse({ format: 'epub', content: await makeEpub(true) }),
    ).rejects.toMatchObject({ code: 'unsafe_archive' });
  });
});

describe('audio-text alignment', () => {
  it('maps exact timed transcript words and applies source-media offsets', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({
      format: 'text',
      documentId: 'lesson-1',
      content: 'Cats are funny.',
    });
    const result = await createDefaultAudioTextAligner().align({
      document,
      audio: { durationMs: 10_000, originalOffsetMs: 5_000 },
      timedTranscript: {
        provider: 'test-asr',
        words: [
          { word: 'Cats', startMs: 100, endMs: 350 },
          { word: 'are', startMs: 400, endMs: 550 },
          { word: 'funny', startMs: 600, endMs: 900 },
        ],
      },
    });

    expect(result).toMatchObject({
      status: 'aligned',
      method: 'timed_transcript_sequence',
      provider: 'test-asr',
      matchedWordCount: 3,
    });
    expect(result.segments[0]).toMatchObject({
      timeStartMs: 5100,
      timeEndMs: 5900,
      status: 'aligned',
    });
    expect(result.words[1]).toMatchObject({ text: 'are', timeStartMs: 5400, status: 'aligned' });
    expect(result.warnings.some((warning) => warning.code === 'asr_sequence_alignment')).toBe(true);
  });

  it('keeps disputed text unmatched instead of assigning a misleading sentence range', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({ format: 'text', content: 'Cats are funny.' });
    const result = await createDefaultAudioTextAligner().align({
      document,
      audio: { durationMs: 5000 },
      timedTranscript: {
        words: [
          { word: 'Cats', startMs: 100, endMs: 350 },
          { word: 'were', startMs: 400, endMs: 550 },
          { word: 'funny', startMs: 600, endMs: 900 },
        ],
      },
    });

    expect(result.status).toBe('needs_review');
    expect(result.segments[0]).toMatchObject({
      timeStartMs: null,
      timeEndMs: null,
      status: 'needs_review',
    });
    expect(result.unmatchedText.map((item) => item.text)).toContain('are');
    expect(result.unmatchedAudio.map((item) => item.text)).toContain('were');
  });

  it('marks all repeated sentence occurrences uncertain when ASR has only one copy', async () => {
    const parser = createDefaultTextParser();
    const document = await parser.parse({ format: 'text', content: 'Go now. Go now.' });
    const result = await createDefaultAudioTextAligner().align({
      document,
      audio: { durationMs: 2000 },
      timedTranscript: {
        words: [
          { word: 'Go', startMs: 100, endMs: 250 },
          { word: 'now.', startMs: 260, endMs: 500 },
        ],
      },
    });

    expect(result.status).toBe('needs_review');
    expect(result.segments[0]).toMatchObject({
      status: 'needs_review',
      timeStartMs: null,
      timeEndMs: null,
    });
    expect(result.words).toHaveLength(4);
    expect(
      result.words.every(
        (word) =>
          word.status === 'needs_review' && word.timeStartMs === null && word.timeEndMs === null,
      ),
    ).toBe(true);
    expect(result.confidence).toBe(0);
    expect(result.warnings.some((warning) => warning.code === 'repeated_text_ambiguity')).toBe(
      true,
    );
  });

  it('preserves the legacy matcher over the same conservative alignment strategy', () => {
    const result = matchTimedTranscription('A short sentence.', [
      { word: 'A', startMs: 0, endMs: 100 },
      { word: 'short', startMs: 101, endMs: 300 },
      { word: 'sentence', startMs: 301, endMs: 600 },
    ]);
    expect(result.needsReview).toBe(false);
    expect(result.segments[0]?.alignmentStatus).toBe('aligned');
  });
});

describe('cloze candidates', () => {
  it('creates non-overlapping source-backed phrase blanks with UTF-16 offsets', () => {
    const source = '🦉 I am looking forward to seeing you again.';
    const blanks = generateRuleClozes(source, {
      preferredPhrases: ['looking forward to'],
      targetHiddenWordRatio: 0.2,
    });
    expect(blanks[0]).toMatchObject({ answer: 'looking forward to', hiddenWordCount: 3 });
    expect(source.slice(blanks[0]!.startOffset, blanks[0]!.endOffset)).toBe(blanks[0]!.answer);
    expect(
      blanks.every(
        (blank, index) => index === 0 || blanks[index - 1]!.endOffset <= blank.startOffset,
      ),
    ).toBe(true);
  });

  it('changes rule targets by mode while keeping every answer inside the source', () => {
    const source = 'The curious foxes were running through fields.';
    const vocabulary = generateRuleClozes(source, {
      mode: 'vocabulary',
      targetHiddenWordRatio: 0.3,
    });
    const listening = generateRuleClozes(source, {
      mode: 'listening_discrimination',
      targetHiddenWordRatio: 0.3,
    });
    const comprehensive = generateRuleClozes(source, {
      mode: 'comprehensive',
      targetHiddenWordRatio: 0.3,
    });
    const vocabularyAnswers = vocabulary.map((item) => item.answer.toLowerCase());
    const listeningAnswers = listening.map((item) => item.answer.toLowerCase());
    expect(
      vocabularyAnswers.some((word) => ['curious', 'foxes', 'running', 'fields'].includes(word)),
    ).toBe(true);
    expect(
      listeningAnswers.some((word) =>
        ['the', 'were', 'through', 'foxes', 'running'].includes(word),
      ),
    ).toBe(true);
    expect(vocabularyAnswers).not.toEqual(listeningAnswers);
    expect(comprehensive.length).toBeGreaterThan(0);
    for (const blank of [...vocabulary, ...listening, ...comprehensive]) {
      expect(source.slice(blank.startOffset, blank.endOffset)).toBe(blank.answer);
    }
  });

  it('accepts only exact, in-bounds, non-overlapping model spans', () => {
    const source = 'An owl listens carefully.';
    const owlStart = source.indexOf('owl');
    const result = validateClozeCandidates(source, {
      candidates: [
        { startOffset: owlStart, endOffset: owlStart + 3, answer: 'owl', hiddenWordCount: 1 },
        { startOffset: owlStart + 1, endOffset: owlStart + 3, answer: 'wl', hiddenWordCount: 1 },
        { startOffset: 0, endOffset: 2, answer: 'ZZ', hiddenWordCount: 1 },
        { startOffset: 100, endOffset: 102, answer: 'xx', hiddenWordCount: 1 },
      ],
    });
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected.map((item) => item.reason)).toEqual([
      'answer_mismatch',
      'overlap',
      'invalid_range',
    ]);
  });
});

async function makeEpub(unsafe: boolean): Promise<Uint8Array> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  zip.file(
    'META-INF/container.xml',
    '<container><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  );
  const secondHref = unsafe ? '../../outside.xhtml' : 'chapter-two.xhtml';
  zip.file(
    'OPS/book.opf',
    `<package><metadata><title>Sample book</title></metadata><manifest><item id="one" href="chapter-one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="${secondHref}" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>`,
  );
  zip.file(
    'OPS/chapter-one.xhtml',
    '<html><head><title>First chapter</title></head><body><main><h1>First chapter</h1><p>first ordered text.</p></main></body></html>',
  );
  zip.file(
    'OPS/chapter-two.xhtml',
    '<html><head><title>Second chapter</title></head><body><main><h1>Second chapter</h1><p>second ordered text.</p></main></body></html>',
  );
  zip.file('outside.xhtml', '<html><body><p>outside</p></body></html>');
  return zip.generateAsync({ type: 'uint8array' });
}

function makePdf(...pages: (string | Array<{ text: string; y: number }>)[]): Uint8Array {
  const childIds = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${childIds}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((page, index) => {
      const lines =
        typeof page === 'string'
          ? [
              { text: page, y: 720 },
              ...(pages.length > 1 ? [{ text: String(index + 1), y: 30 }] : []),
            ]
          : page;
      const stream = lines
        .map(({ text, y }) => `BT /F1 18 Tf 72 ${y} Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`)
        .join(' ');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
        `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new Uint8Array(Buffer.from(pdf));
}
