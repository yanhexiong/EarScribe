import JSZip from 'jszip';
import { marked } from 'marked';
import { ProviderError } from './types.js';

const MAX_ZIP_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_EXPANDED_BYTES = 128 * 1024 * 1024;
const MAX_MARKDOWN_BYTES = 24 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2_000;

type ZipFile = JSZip.JSZipObject;

function zipUncompressedSize(file: ZipFile): number | null {
  const size = (file as unknown as { _data?: { uncompressedSize?: unknown } })._data
    ?.uncompressedSize;
  return typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : null;
}

export async function markdownFromZip(
  bytes: Uint8Array,
): Promise<{ markdown: string; entries: string[] }> {
  if (bytes.byteLength > MAX_ZIP_BYTES)
    throw new ProviderError('invalid_response', 'OCR result archive exceeded the size limit.');
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (error) {
    throw new ProviderError('invalid_response', 'OCR service returned an invalid ZIP archive.', {
      cause: error,
    });
  }
  const entries = Object.values(zip.files).filter((file) => !file.dir);
  if (entries.length > MAX_ZIP_ENTRIES)
    throw new ProviderError('invalid_response', 'OCR result archive contains too many files.');
  let expanded = 0;
  for (const file of entries) {
    const size = zipUncompressedSize(file);
    if (size === null)
      throw new ProviderError('invalid_response', 'OCR result archive has an invalid file size.');
    expanded += size;
    if (expanded > MAX_ZIP_EXPANDED_BYTES)
      throw new ProviderError(
        'invalid_response',
        'OCR result archive expanded beyond the size limit.',
      );
  }
  const markdownFiles = entries.filter((file) => {
    const parts = file.name.split('/');
    return (
      !file.name.includes('\\') &&
      parts.every((part) => part !== '' && part !== '.' && part !== '..') &&
      parts.at(-1)?.toLowerCase() === 'full.md'
    );
  });
  if (markdownFiles.length !== 1)
    throw new ProviderError(
      'invalid_response',
      'OCR result archive must contain one full.md file.',
    );
  const markdownFile = markdownFiles[0]!;
  const markdownSize = zipUncompressedSize(markdownFile);
  if (markdownSize === null || markdownSize > MAX_MARKDOWN_BYTES)
    throw new ProviderError('invalid_response', 'OCR Markdown exceeded the size limit.');
  const markdown = await markdownFile.async('string');
  if (Buffer.byteLength(markdown, 'utf8') > MAX_MARKDOWN_BYTES)
    throw new ProviderError('invalid_response', 'OCR Markdown exceeded the size limit.');
  if (!markdown.trim())
    throw new ProviderError('invalid_response', 'OCR result Markdown is empty.');
  return { markdown, entries: entries.map((file) => file.name).sort() };
}

type MarkdownToken = {
  type?: unknown;
  text?: unknown;
  raw?: unknown;
  tokens?: unknown;
  items?: unknown;
  header?: unknown;
  rows?: unknown;
};

function appendTableRow(row: unknown, output: string[], visit: (items: unknown[]) => void): void {
  if (!Array.isArray(row)) return;
  for (const cell of row) {
    if (typeof cell === 'object' && cell !== null && 'tokens' in cell) {
      if (Array.isArray(cell.tokens)) visit(cell.tokens);
    } else if (typeof cell === 'object' && cell !== null && 'text' in cell) {
      if (typeof cell.text === 'string') output.push(cell.text);
    }
    output.push(' ');
  }
  output.push('\n');
}

function appendListItem(item: unknown, output: string[], visit: (items: unknown[]) => void): void {
  if (typeof item !== 'object' || item === null) return;
  if ('tokens' in item && Array.isArray(item.tokens)) visit(item.tokens);
  else if ('text' in item && typeof item.text === 'string') output.push(item.text);
  output.push('\n');
}

function visitMarkdownTokens(items: unknown[], output: string[]): void {
  const visit = (nested: unknown[]) => visitMarkdownTokens(nested, output);
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue;
    const token = item as MarkdownToken;
    const type = typeof token.type === 'string' ? token.type : '';
    if (type === 'space' || type === 'hr') {
      output.push('\n\n');
      continue;
    }
    if (type === 'table') {
      appendTableRow(token.header, output, visit);
      if (Array.isArray(token.rows))
        for (const row of token.rows) appendTableRow(row, output, visit);
      output.push('\n');
      continue;
    }
    if (Array.isArray(token.tokens)) visit(token.tokens);
    else if (Array.isArray(token.items)) {
      for (const listItem of token.items) appendListItem(listItem, output, visit);
    } else if (typeof token.text === 'string') output.push(token.text);
    else if (type === 'code' && typeof token.raw === 'string') output.push(token.raw);
    if (['heading', 'paragraph', 'blockquote', 'list', 'list_item', 'code'].includes(type))
      output.push('\n\n');
  }
}

export function markdownPlaintext(markdown: string): string {
  const output: string[] = [];
  const tokens = marked.lexer(markdown);
  visitMarkdownTokens(Array.isArray(tokens) ? tokens : [], output);
  return output
    .join('')
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}
