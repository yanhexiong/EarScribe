import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, relative, resolve } from 'node:path';

const cssRoots = ['apps/web/src', 'apps/desktop/bootstrap'];
const designSheet = 'apps/web/src/styles.css';
const generatedBootstrapSheet = 'apps/desktop/bootstrap/design-tokens.css';
const fixedSizes = new Map([
  ['--text-xs', '12px'],
  ['--text-sm', '13px'],
  ['--text-md', '14px'],
  ['--text-material', '15px'],
  ['--text-lg', '16px'],
  ['--text-xl', '18px'],
  ['--text-2xl', '22px'],
  ['--text-3xl', '28px'],
  ['--radius-sm', '8px'],
  ['--radius-md', '12px'],
  ['--radius-lg', '16px'],
  ['--radius-pill', '999px'],
]);
const cssWide = /^(?:inherit|initial|unset|revert|revert-layer)$/i;

export function findDesignTokenViolations(filename, css) {
  const violations = [];
  const source = maskCssCommentsAndStrings(css);
  const blocks = [];
  const canonicalSheet = filename.replaceAll('\\', '/') === designSheet;
  let chunkStart = 0;

  function checkDeclaration(start, end) {
    const declaration = source.slice(start, end).trim();
    const match = declaration.match(/^([\w-]+)\s*:\s*([\s\S]*)$/);
    if (!match) return;
    const property = match[1].toLowerCase();
    const value = match[2].replace(/\s*!important\s*$/i, '').trim();
    const location = `${filename}:${lineAt(source, start)}`;
    if (canonicalSheet && blocks.length === 1 && blocks[0].trim() === ':root') {
      const expected = fixedSizes.get(property);
      if (expected && value !== expected)
        violations.push(`${location}: ${property} must be ${expected}, received ${value}`);
      return;
    }

    if (
      property === 'font-size' &&
      !/^(?:inherit|var\(\s*--text-(?:xs|sm|md|lg|xl|2xl|3xl|material)\s*\))$/i.test(value)
    ) {
      violations.push(`${location}: use a design font-size token instead of ${value}`);
    }
    const colorValue = value.replace(/url\([^)]*\)/gi, '');
    if (/#(?:[\da-f]{3,8})\b/i.test(colorValue)) {
      violations.push(
        `${location}: ${property} contains a hardcoded hex color (${value}); use a design color token`,
      );
    } else if (/\b(?:rgba?|hsla?)\(/i.test(colorValue)) {
      violations.push(`${location}: use a design color token instead of ${value}`);
    }
    if (property === 'border-radius' || property.endsWith('-radius')) {
      const invalid = invalidRadiusValues(value);
      if (invalid.length) {
        violations.push(`${location}: use a radius token or 0 instead of ${invalid.join(', ')}`);
      }
    }
    if (property === 'box-shadow' || property === 'text-shadow') {
      const nonToken = value
        .replace(/var\(\s*--shadow(?:-[\w-]+)?\s*\)/gi, '')
        .replace(/,/g, '')
        .trim();
      if (nonToken && nonToken !== 'none' && !cssWide.test(nonToken))
        violations.push(`${location}: use a design shadow token instead of ${value}`);
    }
  }

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '{') {
      blocks.push(source.slice(chunkStart, index).trim());
      chunkStart = index + 1;
    } else if (character === ';') {
      checkDeclaration(chunkStart, index);
      chunkStart = index + 1;
    } else if (character === '}') {
      checkDeclaration(chunkStart, index);
      blocks.pop();
      chunkStart = index + 1;
    }
  }
  return violations;
}

function maskCssCommentsAndStrings(text) {
  const output = text.split('');
  let index = 0;
  while (index < text.length) {
    if (text[index] === '/' && text[index + 1] === '*') {
      output[index] = output[index + 1] = ' ';
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) {
        if (text[index] !== '\n' && text[index] !== '\r') output[index] = ' ';
        index += 1;
      }
      if (index < text.length) output[index] = output[index + 1] = ' ';
      index += 2;
      continue;
    }
    if (text[index] === '"' || text[index] === "'") {
      const quote = text[index];
      output[index] = ' ';
      index += 1;
      while (index < text.length && text[index] !== quote) {
        if (text[index] === '\\' && index + 1 < text.length) {
          output[index] = output[index + 1] = ' ';
          index += 2;
          continue;
        }
        if (text[index] !== '\n' && text[index] !== '\r') output[index] = ' ';
        index += 1;
      }
      if (index < text.length) output[index] = ' ';
    }
    index += 1;
  }
  return output.join('');
}

function invalidRadiusValues(value) {
  if (cssWide.test(value)) return [];
  return value
    .replace(/var\(\s*--radius-(?:sm|md|lg|pill)\s*\)/gi, '')
    .trim()
    .split(/[\s/]+/)
    .filter((part) => part && part !== '0');
}

function lineAt(source, offset) {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (source[index] === '\n') line += 1;
  }
  return line;
}

async function walk(directory, failures = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(path, failures);
    } else if (entry.isFile() && path.endsWith('.css')) {
      const filename = relative(process.cwd(), path).replaceAll('\\', '/');
      if (filename === generatedBootstrapSheet) continue;
      const source = await readFile(path, 'utf8');
      failures.push(...findDesignTokenViolations(filename, source));
    }
  }
  return failures;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const results = await Promise.all(cssRoots.map((directory) => walk(resolve(directory))));
  const failures = results.flat();
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Design token boundary: OK');
  }
}
