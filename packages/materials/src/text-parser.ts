import { fileURLToPath } from 'node:url';
import type JSZip from 'jszip';
import type {
  DocumentWarning,
  ParsedChapter,
  ParsedDocument,
  ParsedParagraph,
  ParsedTextSegment,
  SourceAnchor,
  TextDocumentFormat,
  TextParserPort,
  TextParseInput,
} from './types.js';
import { parsePlainText, parseSrt, parseVtt } from './transcript-parsers.js';
import { parseAss } from './ass-transcript-parser.js';

const DEFAULT_MAX_INPUT_BYTES = 50 * 1024 * 1024;
const MAX_EPUB_ENTRIES = 5_000;
const MAX_EPUB_UNCOMPRESSED_BYTES = 150 * 1024 * 1024;
const MAX_EPUB_CHAPTERS = 500;
const MAX_DOCUMENT_PAGES = 5_000;
const MAX_EXTRACTED_CHARACTERS = 5_000_000;

declare const __LISTENING_STATIC_BACKEND__: boolean | undefined;

export class TextParseError extends Error {
  readonly code:
    | 'unsupported_format'
    | 'input_too_large'
    | 'invalid_document'
    | 'unsafe_archive'
    | 'document_too_complex';

  constructor(code: TextParseError['code'], message: string, options: { cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'TextParseError';
    this.code = code;
  }
}

export interface TextBlock {
  text: string;
  sourceAnchor: SourceAnchor;
  timeStartMs?: number | null;
  timeEndMs?: number | null;
  alignmentStatus?: ParsedTextSegment['alignmentStatus'];
  confidence?: number | null;
  evidence?: string[];
  beginsChapter?: boolean;
  chapterTitle?: string | null;
}

export interface ParserContext {
  format: TextDocumentFormat;
  input: TextParseInput;
  id: string;
  title: string | null;
  originalText: string | null;
  warnings: DocumentWarning[];
}

export interface TextFormatParserPort {
  readonly format: TextDocumentFormat;
  parse(context: ParserContext, content: string | Uint8Array): Promise<TextBlock[]>;
}

function anchor(kind: SourceAnchor['kind'], values: Partial<SourceAnchor> = {}): SourceAnchor {
  return {
    kind,
    ordinal: values.ordinal ?? null,
    sourceId: values.sourceId ?? null,
    pageNumber: values.pageNumber ?? null,
    href: values.href ?? null,
    startOffset: values.startOffset ?? null,
    endOffset: values.endOffset ?? null,
  };
}

function issue(
  code: string,
  message: string,
  sourceAnchor: SourceAnchor | null = null,
): DocumentWarning {
  return { code, message, sourceAnchor };
}

function asUtf8(content: string | Uint8Array): string {
  if (typeof content === 'string') return content;
  return new TextDecoder('utf-8', { fatal: false }).decode(content);
}

function byteLength(content: string | Uint8Array): number {
  return typeof content === 'string'
    ? new TextEncoder().encode(content).byteLength
    : content.byteLength;
}

function inferFormat(input: TextParseInput): TextDocumentFormat {
  if (input.format !== 'auto') return input.format;
  const filename = input.filename?.toLowerCase() ?? '';
  const mimeType = input.mimeType?.toLowerCase().split(';', 1)[0]?.trim() ?? '';
  if (filename.endsWith('.srt') || /(?:x-subrip|application\/srt)/u.test(mimeType)) return 'srt';
  if (filename.endsWith('.vtt') || mimeType === 'text/vtt') return 'vtt';
  if (
    filename.endsWith('.ass') ||
    filename.endsWith('.ssa') ||
    /(?:text\/x-ssa|application\/x-ass)/u.test(mimeType)
  )
    return 'ass';
  if (
    filename.endsWith('.html') ||
    filename.endsWith('.htm') ||
    mimeType === 'text/html' ||
    mimeType === 'application/xhtml+xml'
  )
    return 'html';
  if (filename.endsWith('.pdf') || mimeType === 'application/pdf') return 'pdf';
  if (filename.endsWith('.epub') || mimeType === 'application/epub+zip') return 'epub';
  if (!filename && typeof input.content === 'string') {
    const prefix = input.content.slice(0, 4096).replace(/\r\n?/g, '\n').trimStart();
    if (/^WEBVTT(?:[ \t\n]|$)/u.test(prefix)) return 'vtt';
    if (/^\s*\[Script Info\][\s\S]*^\s*\[Events\]/imu.test(prefix)) return 'ass';
    if (
      /^(?:\d+\n)?\d{2,}:\d{2}:\d{2}[,.]\d{3}[ \t]+-->[ \t]+\d{2,}:\d{2}:\d{2}[,.]\d{3}[^\n]*\n/u.test(
        prefix,
      )
    )
      return 'srt';
  }
  return 'text';
}

function fallbackTitle(input: TextParseInput): string | null {
  const filename = input.filename
    ?.replace(/\.[^.]+$/u, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return filename || null;
}

function extractParagraphText(content: string): string[] {
  return parsePlainText(content).segments.map((segment) => segment.text);
}

function blocksFromPlainText(
  content: string,
  sourceAnchorKind: SourceAnchor['kind'] = 'paragraph',
): TextBlock[] {
  const parsed = parsePlainText(content);
  return parsed.segments.map((segment, ordinal) => ({
    text: segment.text,
    sourceAnchor: anchor(sourceAnchorKind, {
      ordinal,
      startOffset: segment.textStartOffset,
      endOffset: segment.textEndOffset,
    }),
    timeStartMs: null,
    timeEndMs: null,
    alignmentStatus: 'unmatched',
  }));
}

function buildDocument(context: ParserContext, blocks: TextBlock[]): ParsedDocument {
  const retained = blocks.filter((block) => block.text.trim().length > 0);
  if (retained.length === 0) {
    context.warnings.push(
      issue('empty_text', 'No readable text was found in the selected document.'),
    );
  }
  let text = '';
  const chapters: ParsedChapter[] = [];
  const paragraphs: ParsedParagraph[] = [];
  const segments: ParsedTextSegment[] = [];
  let chapterOrdinal = -1;
  let currentChapter: ParsedChapter | null = null;
  for (const block of retained) {
    if (!currentChapter || block.beginsChapter) {
      if (currentChapter) currentChapter.endOffset = text.length;
      chapterOrdinal += 1;
      currentChapter = {
        id: `${context.id}:chapter:${chapterOrdinal}`,
        title: block.chapterTitle?.trim() || (chapterOrdinal === 0 ? context.title : null),
        ordinal: chapterOrdinal,
        startOffset: text.length,
        endOffset: text.length,
        sourceAnchor: block.sourceAnchor,
      };
      chapters.push(currentChapter);
    }
    if (text.length > 0) text += '\n\n';
    const startOffset = text.length;
    const blockText = block.text.trim();
    text += blockText;
    const endOffset = text.length;
    const paragraphOrdinal = paragraphs.length;
    const paragraphId = `${context.id}:paragraph:${paragraphOrdinal}`;
    const segmentId = `${context.id}:segment:${segments.length}`;
    paragraphs.push({
      id: paragraphId,
      chapterId: currentChapter.id,
      ordinal: paragraphOrdinal,
      startOffset,
      endOffset,
      sourceAnchor: block.sourceAnchor,
    });
    segments.push({
      id: segmentId,
      chapterId: currentChapter.id,
      paragraphId,
      ordinal: segments.length,
      text: blockText,
      startOffset,
      endOffset,
      timeStartMs: block.timeStartMs ?? null,
      timeEndMs: block.timeEndMs ?? null,
      alignmentStatus: block.alignmentStatus ?? 'unmatched',
      confidence: block.confidence ?? null,
      evidence: block.evidence ?? [],
      sourceAnchor: block.sourceAnchor,
    });
  }
  if (currentChapter) currentChapter.endOffset = text.length;
  return {
    schemaVersion: 1,
    id: context.id,
    format: context.format,
    filename: context.input.filename ?? null,
    mimeType: context.input.mimeType ?? null,
    sourceUrl: context.input.sourceUrl ?? null,
    title: context.title,
    originalText: context.originalText,
    text,
    chapters,
    paragraphs,
    segments,
    warnings: context.warnings,
  };
}

class PlainTextParser implements TextFormatParserPort {
  readonly format = 'text' as const;

  async parse(context: ParserContext, content: string | Uint8Array): Promise<TextBlock[]> {
    const text = asUtf8(content).replace(/^\uFEFF/u, '');
    return blocksFromPlainText(text);
  }
}

class SubtitleTextParser implements TextFormatParserPort {
  constructor(readonly format: 'srt' | 'vtt' | 'ass') {}

  async parse(context: ParserContext, content: string | Uint8Array): Promise<TextBlock[]> {
    const raw = asUtf8(content);
    const parsed =
      this.format === 'srt' ? parseSrt(raw) : this.format === 'vtt' ? parseVtt(raw) : parseAss(raw);
    for (const parsedIssue of parsed.issues) {
      context.warnings.push(
        issue(
          parsedIssue.code,
          parsedIssue.message,
          parsedIssue.segmentOrdinal === null
            ? null
            : anchor('subtitle_cue', { ordinal: parsedIssue.segmentOrdinal }),
        ),
      );
    }
    return parsed.segments.map((segment, ordinal) => ({
      text: segment.text,
      sourceAnchor: anchor('subtitle_cue', { ordinal }),
      timeStartMs: segment.timeStartMs,
      timeEndMs: segment.timeEndMs,
      alignmentStatus: segment.alignmentStatus,
      evidence: segment.timeStartMs === null ? [] : ['provided_subtitle_timestamp'],
    }));
  }
}

async function readableHtmlBlocks(
  content: string,
  href: string | null = null,
  contentSelector: string | null = null,
  contentExcludeSelectors: string[] = [],
): Promise<{
  title: string | null;
  blocks: TextBlock[];
  warnings: DocumentWarning[];
}> {
  const { load } = await import('cheerio');
  const $ = load(content);
  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('h1').first().text().trim() ||
    $('title').first().text().trim() ||
    null;
  const warnings: DocumentWarning[] = [];
  const blocks: TextBlock[] = [];
  let roots;
  if (contentSelector) {
    const matches = [...new Set($(contentSelector).toArray())];
    if (matches.length === 0) {
      return {
        title,
        blocks,
        warnings: [
          issue(
            'content_selector_missing',
            'The configured content selector was not found in the source page.',
            anchor('html_element', { href }),
          ),
        ],
      };
    }
    const matchedRoots = new Set(matches);
    roots = matches.filter(
      (element) =>
        !$(element)
          .parents()
          .toArray()
          .some((parent) => matchedRoots.has(parent)),
    );
  } else {
    let $root = $('main').first();
    if (!$root.length) $root = $('article').first();
    if (!$root.length) $root = $('[role="main"]').first();
    if (!$root.length) $root = $('body');
    roots = $root.toArray();
  }

  let fallbackUsed = false;
  for (const root of roots) {
    const content = $(root).clone();
    content
      .find(
        [
          'script',
          'style',
          'noscript',
          'svg',
          'nav',
          'header',
          'footer',
          'aside',
          'form',
          'button',
          'iframe',
          'template',
          ...contentExcludeSelectors,
        ].join(','),
      )
      .remove();
    const rootNode = content.get(0);
    const rootTag = rootNode && 'tagName' in rootNode ? rootNode.tagName.toLowerCase() : '';
    const rootIsBlock = /^(?:h[1-4]|p|li|blockquote|pre)$/u.test(rootTag);
    let rootBlockCount = 0;
    const appendBlock = (tag: string, element: typeof content) => {
      const textContent = element.clone();
      textContent.find('br').replaceWith('\n');
      const text = textContent
        .text()
        .replace(/[^\S\n]+/gu, ' ')
        .replace(/ *\n */gu, '\n')
        .trim();
      if (!text || text.length < 2) return;
      const heading = /^h[1-3]$/u.test(tag);
      blocks.push({
        text,
        sourceAnchor: anchor('html_element', { ordinal: blocks.length, sourceId: tag, href }),
        beginsChapter: heading && blocks.length > 0,
        chapterTitle: heading ? text : null,
        alignmentStatus: 'unmatched',
      });
      rootBlockCount += 1;
    };

    if (rootIsBlock) {
      appendBlock(rootTag, content);
    } else {
      const blockNodes = content
        .find('h1,h2,h3,h4,p,li,blockquote,pre')
        .toArray()
        .filter((element) => {
          const $element = $(element);
          if (
            $element.parents('li,blockquote,pre').length > 0 &&
            !['li', 'blockquote', 'pre'].includes(element.tagName)
          )
            return false;
          return true;
        });
      for (const element of blockNodes) {
        appendBlock(element.tagName.toLowerCase(), $(element));
      }
    }

    if (rootBlockCount === 0) {
      const textContent = content.clone();
      textContent.find('br').replaceWith('\n');
      const fallback = textContent
        .text()
        .replace(/[^\S\n]+/gu, ' ')
        .replace(/ *\n */gu, '\n')
        .trim();
      if (fallback) {
        if (!fallbackUsed) {
          warnings.push(
            issue(
              'html_fallback_extraction',
              'Structured article text was not found; extracted readable page text as a fallback.',
              anchor('html_element', { href }),
            ),
          );
          fallbackUsed = true;
        }
        blocks.push({
          text: fallback,
          sourceAnchor: anchor('html_element', {
            ordinal: blocks.length,
            sourceId: 'body-text',
            href,
          }),
          alignmentStatus: 'unmatched',
        });
      }
    }
  }
  return { title, blocks, warnings };
}

class HtmlTextParser implements TextFormatParserPort {
  readonly format = 'html' as const;

  async parse(context: ParserContext, content: string | Uint8Array): Promise<TextBlock[]> {
    const extracted = await readableHtmlBlocks(
      asUtf8(content),
      context.input.sourceUrl ?? null,
      context.input.contentSelector ?? null,
      context.input.contentExcludeSelectors ?? [],
    );
    context.title = extracted.title ?? context.title;
    context.warnings.push(...extracted.warnings);
    return extracted.blocks;
  }
}

class PdfTextParser implements TextFormatParserPort {
  readonly format = 'pdf' as const;

  async parse(context: ParserContext, content: string | Uint8Array): Promise<TextBlock[]> {
    if (typeof content === 'string') {
      throw new TextParseError('invalid_document', 'PDF input must be provided as bytes.');
    }
    const packaged =
      typeof __LISTENING_STATIC_BACKEND__ !== 'undefined' && __LISTENING_STATIC_BACKEND__;
    // The desktop bundle has no native canvas. PDF.js needs DOMMatrix even for text extraction.
    if ((packaged || process.env.LISTENING_DESKTOP === '1') && !globalThis.DOMMatrix) {
      const { default: CSSMatrix } = await import('@thednp/dommatrix');
      globalThis.DOMMatrix = CSSMatrix as unknown as typeof DOMMatrix;
    }
    const assets = new URL('../assets/pdfjs/', import.meta.url);
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    if (packaged) pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', assets).href;
    const task = pdfjs.getDocument({
      data: new Uint8Array(content),
      disableFontFace: true,
      useSystemFonts: true,
      ...(packaged && {
        cMapUrl: pdfAssetPath(assets, 'cmaps/'),
        iccUrl: pdfAssetPath(assets, 'iccs/'),
        standardFontDataUrl: pdfAssetPath(assets, 'standard_fonts/'),
        wasmUrl: pdfAssetPath(assets, 'wasm/'),
      }),
    });
    const pdf = await task.promise;
    const blocks: TextBlock[] = [];
    try {
      if (pdf.numPages > MAX_DOCUMENT_PAGES) {
        throw new TextParseError('document_too_complex', 'PDF has too many pages for one import.');
      }
      try {
        const metadata = await pdf.getMetadata();
        const title = (metadata.info as { Title?: unknown } | undefined)?.Title;
        if (typeof title === 'string' && title.trim()) context.title = title.trim();
      } catch {
        context.warnings.push(
          issue('missing_pdf_metadata', 'PDF document metadata could not be read.'),
        );
      }
      const range = context.input.pdfPages;
      if (
        range &&
        (!Number.isInteger(range.start) ||
          !Number.isInteger(range.end) ||
          range.start < 1 ||
          range.end < range.start ||
          range.end > pdf.numPages)
      )
        throw new TextParseError('invalid_document', 'PDF page range is invalid.');
      for (
        let pageNumber = range?.start ?? 1;
        pageNumber <= (range?.end ?? pdf.numPages);
        pageNumber += 1
      ) {
        const page = await pdf.getPage(pageNumber);
        const footerTop = page.view[1] + (page.view[3] - page.view[1]) / 10;
        const textContent = await page.getTextContent();
        const textItems = textContent.items.flatMap((item) => {
          const candidate = item as {
            str?: unknown;
            hasEOL?: unknown;
            height?: unknown;
            transform?: unknown;
          };
          return typeof candidate.str === 'string'
            ? [
                {
                  str: candidate.str,
                  hasEOL: candidate.hasEOL === true,
                  height: typeof candidate.height === 'number' ? candidate.height : 0,
                  y:
                    Array.isArray(candidate.transform) && typeof candidate.transform[5] === 'number'
                      ? candidate.transform[5]
                      : null,
                },
              ]
            : [];
        });
        // PDF content streams can list a printed footer before any body text.
        const items = range?.omitNumericFooters
          ? textItems.filter(
              (item) =>
                item.y === null || item.y > footerTop || item.str.trim() !== String(pageNumber),
            )
          : textItems;
        const text = items
          .map((item, index) => {
            const previous = items[index - 1];
            const yGap =
              previous?.y !== null && previous?.y !== undefined && item.y !== null
                ? Math.abs(previous.y - item.y)
                : 0;
            const paragraphGap = previous && yGap > Math.max(8, previous.height, item.height) * 1.7;
            const separator = previous
              ? paragraphGap
                ? '\n\n'
                : previous.hasEOL
                  ? '\n'
                  : ' '
              : '';
            return `${separator}${item.str}`;
          })
          .join('')
          .replace(/[\t ]+/g, ' ')
          .trim();
        if (!text) {
          context.warnings.push(
            issue(
              'empty_pdf_page',
              `PDF page ${pageNumber} did not contain extractable text.`,
              anchor('pdf_page', { pageNumber }),
            ),
          );
          continue;
        }
        const paragraphs = extractParagraphText(text);
        const headings = context.input.omitPdfLeadingHeadings;
        if (
          pageNumber === (range?.start ?? 1) &&
          headings?.every((heading, index) => paragraphs[index] === heading)
        )
          paragraphs.splice(0, headings.length);
        for (const paragraph of paragraphs) {
          blocks.push({
            text: paragraph,
            sourceAnchor: anchor('pdf_page', { pageNumber, ordinal: blocks.length }),
            alignmentStatus: 'unmatched',
          });
        }
      }
      context.warnings.push(
        issue(
          'pdf_reading_order',
          'PDF text follows the parser reading order; check columns and page breaks before use.',
        ),
      );
      return blocks;
    } finally {
      await pdf.destroy();
    }
  }
}

function pdfAssetPath(assets: URL, directory: string): string {
  // PDF.js checks for a forward slash even though its Node factory reads a native file path.
  return fileURLToPath(new URL(directory, assets)).replace(/\\$/u, '/');
}

function decodeArchivePath(value: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    decoded = value;
  }
  return decoded.replace(/\\/g, '/').split(/[?#]/u, 1)[0] ?? '';
}

function safeArchivePath(base: string, href: string): string {
  const decoded = decodeArchivePath(href);
  if (/^(?:[a-z]+:|\/\/|\/)/iu.test(decoded)) {
    throw new TextParseError('unsafe_archive', 'EPUB contains an external or absolute spine path.');
  }
  const parts = base.split('/').filter(Boolean);
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0)
        throw new TextParseError('unsafe_archive', 'EPUB spine path escapes the archive root.');
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

function uncompressedSize(file: JSZip.JSZipObject): number {
  const data = (file as unknown as { _data?: { uncompressedSize?: number } })._data;
  return data?.uncompressedSize ?? 0;
}

class EpubTextParser implements TextFormatParserPort {
  readonly format = 'epub' as const;

  async parse(context: ParserContext, content: string | Uint8Array): Promise<TextBlock[]> {
    if (typeof content === 'string') {
      throw new TextParseError('invalid_document', 'EPUB input must be provided as bytes.');
    }
    const { default: JSZip } = await import('jszip');
    const { load } = await import('cheerio');
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(content, { checkCRC32: false, createFolders: false });
    } catch (error) {
      throw new TextParseError('invalid_document', 'EPUB archive could not be opened.', {
        cause: error,
      });
    }
    const entries = Object.values(zip.files).filter((file) => !file.dir);
    if (
      entries.length > MAX_EPUB_ENTRIES ||
      entries.reduce((sum, file) => sum + uncompressedSize(file), 0) > MAX_EPUB_UNCOMPRESSED_BYTES
    ) {
      throw new TextParseError(
        'unsafe_archive',
        'EPUB exceeds archive entry or expanded-size limits.',
      );
    }
    let containerFile = zip.file('META-INF/container.xml');
    let opfPath: string | null = null;
    if (containerFile) {
      const containerText = await containerFile.async('string');
      const $container = load(containerText, { xmlMode: true });
      opfPath = $container('rootfile').first().attr('full-path') ?? null;
    }
    if (!opfPath)
      opfPath = entries.find((file) => file.name.toLowerCase().endsWith('.opf'))?.name ?? null;
    if (!opfPath)
      throw new TextParseError('invalid_document', 'EPUB package document was not found.');
    const safeOpfPath = safeArchivePath('', opfPath);
    const opfFile = zip.file(safeOpfPath);
    if (!opfFile)
      throw new TextParseError(
        'invalid_document',
        'EPUB package document path is missing from the archive.',
      );
    const opfText = await opfFile.async('string');
    const $opf = load(opfText, { xmlMode: true });
    const packageTitle =
      $opf('metadata title').first().text().trim() || $opf('dc\\:title').first().text().trim();
    if (packageTitle) context.title = packageTitle;
    const manifest = new Map<string, { href: string; mediaType: string }>();
    $opf('manifest item').each((_index, element) => {
      const id = $opf(element).attr('id');
      const href = $opf(element).attr('href');
      if (id && href) manifest.set(id, { href, mediaType: $opf(element).attr('media-type') ?? '' });
    });
    const spineItems = $opf('spine itemref')
      .toArray()
      .map((element) => manifest.get($opf(element).attr('idref') ?? ''))
      .filter((item): item is { href: string; mediaType: string } => !!item)
      .filter(
        (item) =>
          /(?:xhtml|html)/iu.test(item.mediaType) || /\.(?:xhtml?|html?)$/iu.test(item.href),
      );
    if (spineItems.length === 0)
      throw new TextParseError('invalid_document', 'EPUB reading order contains no HTML chapters.');
    if (spineItems.length > MAX_EPUB_CHAPTERS)
      throw new TextParseError(
        'document_too_complex',
        'EPUB has too many chapters for one import.',
      );

    const blocks: TextBlock[] = [];
    const packageDirectory = safeOpfPath.includes('/')
      ? safeOpfPath.slice(0, safeOpfPath.lastIndexOf('/'))
      : '';
    for (let ordinal = 0; ordinal < spineItems.length; ordinal += 1) {
      const item = spineItems[ordinal];
      if (!item) continue;
      const path = safeArchivePath(packageDirectory, item.href);
      const file = zip.file(path);
      if (!file) {
        context.warnings.push(
          issue(
            'missing_epub_spine_item',
            'EPUB chapter resource was missing.',
            anchor('epub_spine_item', { ordinal, href: item.href }),
          ),
        );
        continue;
      }
      if (uncompressedSize(file) > 20 * 1024 * 1024) {
        context.warnings.push(
          issue(
            'oversized_epub_spine_item',
            'EPUB chapter was skipped because it exceeded the per-chapter size limit.',
            anchor('epub_spine_item', { ordinal, href: item.href }),
          ),
        );
        continue;
      }
      const html = await file.async('string');
      if (html.length > MAX_EXTRACTED_CHARACTERS) {
        throw new TextParseError(
          'document_too_complex',
          'EPUB extracted text exceeds the configured size limit.',
        );
      }
      const extracted = await readableHtmlBlocks(html, item.href);
      context.warnings.push(
        ...extracted.warnings.map((warning) => ({
          ...warning,
          sourceAnchor: anchor('epub_spine_item', { ordinal, href: item.href }),
        })),
      );
      extracted.blocks.forEach((block, blockIndex) => {
        blocks.push({
          ...block,
          sourceAnchor: anchor('epub_spine_item', {
            ordinal,
            sourceId: String(blockIndex),
            href: item.href,
          }),
          beginsChapter: blockIndex === 0,
          chapterTitle: extracted.title,
        });
      });
    }
    context.warnings.push(
      issue(
        'epub_reading_order',
        'EPUB chapters follow the package spine order; verify footnotes and multi-column reading order.',
      ),
    );
    return blocks;
  }
}

export class TextParserRegistry implements TextParserPort {
  private readonly parsers = new Map<TextDocumentFormat, TextFormatParserPort>();

  constructor(parsers: TextFormatParserPort[] = []) {
    for (const parser of parsers) this.register(parser);
  }

  register(parser: TextFormatParserPort): this {
    this.parsers.set(parser.format, parser);
    return this;
  }

  async parse(input: TextParseInput): Promise<ParsedDocument> {
    const format = inferFormat(input);
    const parser = this.parsers.get(format);
    if (!parser)
      throw new TextParseError('unsupported_format', `No parser is registered for ${format}.`);
    const limit = input.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
    if (byteLength(input.content) > limit)
      throw new TextParseError(
        'input_too_large',
        'Text source exceeds the configured input size limit.',
      );
    const id = input.documentId ?? globalThis.crypto.randomUUID();
    const context: ParserContext = {
      format,
      input,
      id,
      title: fallbackTitle(input),
      originalText: typeof input.content === 'string' ? input.content : null,
      warnings: [],
    };
    const blocks = await parser.parse(context, input.content);
    const document = buildDocument(context, blocks);
    if (document.text.length > MAX_EXTRACTED_CHARACTERS) {
      throw new TextParseError(
        'document_too_complex',
        'Extracted document exceeds the configured text size limit.',
      );
    }
    return document;
  }
}

export function createDefaultTextParser(): TextParserPort {
  return new TextParserRegistry([
    new PlainTextParser(),
    new SubtitleTextParser('srt'),
    new SubtitleTextParser('vtt'),
    new SubtitleTextParser('ass'),
    new HtmlTextParser(),
    new PdfTextParser(),
    new EpubTextParser(),
  ]);
}
