import type { ShelfExportOptions } from '@listening/contracts';
import type { ExportPart, ExportSentence } from './shelf-export-plan.js';

interface PromptRow {
  prompt: string;
  answer: string;
}

// Eight source fragments usually form a readable paragraph; the limit comes from the R40 handout design.
const passageSoftFragmentCount = 8;
// Permit fragments after the soft boundary until sentence punctuation, with a hard bound of 17 fragments.
const passageHardFragmentCount = 16;
// Preserve the existing pause boundary, but only after a complete sentence.
const passagePauseMs = 1500;
const sentenceEndPattern = /[.!?…](?:["'”’»›」』】）》)\]}])*\s*$/u;

const escapeXml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function buildHandoutBody(
  options: ShelfExportOptions,
  parts: ExportPart[],
  answersOnly: boolean,
): string {
  const rows = buildPromptRows(parts);
  let body = paragraph(options.document.title + (answersOnly ? ' · 答案' : ''), 'Title');
  body += paragraph('听写讲义') + pageBreak() + heading('目录', 1);
  body += parts.map((part) => tableOfContentsEntry(part, options)).join('');
  if (!answersOnly) {
    for (const part of parts) {
      body += pageBreak() + heading(partHeading(part, options), 1);
      if (options.audio.enabled !== false)
        body += paragraph(
          `配套音频：audio/${part.audioFileName} · ${(part.audioDurationMs / 60000).toFixed(1)} 分钟`,
        );
      body += renderPartSentences(part, options, rows);
      if (options.document.answers === 'after_each')
        body += pageBreak() + renderAnswerPart(part, options, rows);
    }
  }
  if (answersOnly || options.document.answers === 'appendix')
    body +=
      pageBreak() +
      heading('答案', 1) +
      parts.map((part) => renderAnswerPart(part, options, rows)).join('');
  return body;
}

function buildPromptRows(parts: readonly ExportPart[]): Map<ExportSentence, PromptRow> {
  const rows = new Map<ExportSentence, PromptRow>();
  let number = 0;
  for (const part of parts) {
    for (const sentence of part.sentences) {
      if (sentence.mode === 'sentence') {
        number++;
        rows.set(sentence, {
          prompt: `${number}. __________________________________________________`,
          answer: `${number}. ${sentence.segment.text}`,
        });
        continue;
      }
      let cursor = 0;
      let prompt = '';
      const answers: string[] = [];
      for (const blank of sentence.blanks) {
        number++;
        prompt += sentence.segment.text.slice(cursor, blank.startOffset) + `（${number}）________`;
        cursor = blank.endOffset;
        answers.push(`${number}. ${blank.answer}`);
      }
      prompt += sentence.segment.text.slice(cursor);
      rows.set(sentence, { prompt, answer: answers.join('；') });
    }
  }
  return rows;
}

function renderPartSentences(
  part: ExportPart,
  options: ShelfExportOptions,
  rows: ReadonlyMap<ExportSentence, PromptRow>,
): string {
  let content = '';
  let index = 0;
  let lastPath: string[] | undefined;
  let lastEntryId = '';
  while (index < part.sentences.length) {
    const sentence = part.sentences[index]!;
    const path = sentence.sectionPath ?? part.sectionPath;
    if (!samePath(lastPath, path)) {
      if (path.length) content += heading(path.join(' / '), 2);
      lastPath = path;
      lastEntryId = '';
    }
    if (lastEntryId !== sentence.entryId) {
      content += heading(sentence.unitTitle, 3);
      lastEntryId = sentence.entryId;
    }
    if (options.document.layout === 'passage') {
      const passage = collectPassage(part.sentences, index, path);
      const prompts = passage.sentences.map((item) => rows.get(item)!.prompt);
      content += paragraph(prompts.join(' '));
      if (options.translation.include === 'handout') {
        const translations = passage.sentences
          .map((item) => item.translation)
          .filter((translation): translation is string => Boolean(translation));
        if (translations.length) content += paragraph(translations.join(''));
      }
      index = passage.nextIndex;
      continue;
    }
    content += renderSentence(sentence, rows.get(sentence)!.prompt, options);
    index++;
  }
  return content;
}

function collectPassage(
  sentences: readonly ExportSentence[],
  start: number,
  path: readonly string[],
): { sentences: ExportSentence[]; nextIndex: number } {
  const passage = [sentences[start]!];
  let index = start + 1;
  while (index < sentences.length) {
    const previous = passage.at(-1)!;
    const current = sentences[index]!;
    const previousPath = previous.sectionPath ?? path;
    const currentPath = current.sectionPath ?? path;
    const pause =
      previous.segment.timeEndMs === null || current.segment.timeStartMs === null
        ? 0
        : current.segment.timeStartMs - previous.segment.timeEndMs;
    const sentenceEnded = endsSentence(previous.segment.text);
    if (
      current.entryId !== previous.entryId ||
      !samePath(previousPath, currentPath) ||
      (sentenceEnded && pause >= passagePauseMs) ||
      (passage.length >= passageSoftFragmentCount && sentenceEnded)
    )
      break;
    passage.push(current);
    index++;
    if (passage.length > passageHardFragmentCount) break;
  }
  return { sentences: passage, nextIndex: index };
}

function endsSentence(text: string): boolean {
  return sentenceEndPattern.test(text);
}

function renderSentence(
  sentence: ExportSentence,
  prompt: string,
  options: ShelfExportOptions,
): string {
  if (options.translation.include !== 'handout') return paragraph(prompt);
  return bilingual(prompt, sentence.translation, options.translation.layout === 'columns');
}

function renderAnswerPart(
  part: ExportPart,
  options: ShelfExportOptions,
  rows: ReadonlyMap<ExportSentence, PromptRow>,
): string {
  let content = heading(partHeading(part, options) + ' · 答案', 1);
  let lastPath: string[] | undefined;
  let lastEntryId = '';
  for (const sentence of part.sentences) {
    const path = sentence.sectionPath ?? part.sectionPath;
    if (!samePath(lastPath, path)) {
      if (path.length) content += heading(path.join(' / '), 2);
      lastPath = path;
      lastEntryId = '';
    }
    if (lastEntryId !== sentence.entryId) {
      content += heading(sentence.unitTitle, 3);
      lastEntryId = sentence.entryId;
    }
    content += paragraph(rows.get(sentence)!.answer);
    content += answerTranscript(sentence, options);
  }
  return content;
}

function answerTranscript(sentence: ExportSentence, options: ShelfExportOptions): string {
  if (options.translation.include !== 'none')
    return bilingual(
      sentence.segment.text,
      sentence.translation,
      options.translation.layout === 'columns',
    );
  return options.document.includeTranscript && sentence.mode === 'cloze'
    ? paragraph(sentence.segment.text)
    : '';
}

function tableOfContentsEntry(part: ExportPart, options: ShelfExportOptions): string {
  if (options.split.kind !== 'daily')
    return paragraph(`${partHeading(part, options)} · ${part.sectionPath.join(' / ')}`);
  const chapters = (part.sectionPaths ?? []).map((path) => path.join(' / '));
  return paragraph(
    `${partHeading(part, options)}${chapters.length ? `：${chapters.join(' → ')}` : ''}`,
  );
}

function partHeading(part: ExportPart, options: ShelfExportOptions): string {
  return options.split.kind === 'daily'
    ? `第 ${part.index} 天`
    : `第 ${part.index} 次 · ${part.title}`;
}

function samePath(left: readonly string[] | undefined, right: readonly string[]): boolean {
  return (
    Boolean(left) &&
    left!.length === right.length &&
    left!.every((part, index) => part === right[index])
  );
}

function paragraph(text: string, style?: string): string {
  const styleXml = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '';
  return `<w:p>${styleXml}<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function heading(text: string, level: 1 | 2 | 3): string {
  return paragraph(text, `Heading${level}`);
}

function bilingual(en: string, zh: string | null, columns: boolean): string {
  if (!columns) return paragraph(en) + (zh ? paragraph(zh) : '');
  return `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid><w:tr><w:tc>${paragraph(en)}</w:tc><w:tc>${paragraph(zh ?? '')}</w:tc></w:tr></w:tbl>`;
}

function pageBreak(): string {
  return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
}
