import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ParserRuleConflictError,
  exportParserRules,
  importParserRules,
  readParserRules,
  removeParserRule,
  saveParserRule,
  setParserRuleEnabled,
  type ParserRule,
} from './parser-rules.js';

const directories: string[] = [];

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'listening-parser-rules-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const customRule = (overrides: Partial<ParserRule> = {}): ParserRule => ({
  id: 'local-news',
  name: 'Local news',
  description: 'Article text for the local news website.',
  version: 1,
  hosts: ['news.example.test'],
  contentSelector: 'article.story',
  titleSelector: 'h1',
  excludeSelectors: ['aside'],
  ...overrides,
});

describe('parser rule persistence', () => {
  it('ships enabled ELLLO and manual templates without auto-matching empty host rules', async () => {
    const rules = readParserRules(await makeDirectory());
    expect(rules.map(({ rule }) => rule.id)).toEqual([
      'elllo-transcript',
      'article-template',
      'manual-selector',
    ]);
    expect(rules.every(({ enabled }) => enabled)).toBe(true);
    expect(rules.find(({ rule }) => rule.id === 'article-template')?.rule.hosts).toEqual([]);
  });

  it('saves edits with optimistic versions and persists enable state separately', async () => {
    const dataDir = await makeDirectory();
    const created = saveParserRule(dataDir, customRule(), 0);
    expect(created.rule.version).toBe(1);
    const updated = saveParserRule(
      dataDir,
      customRule({ name: 'Updated local news' }),
      created.rule.version,
    );
    expect(updated.rule.version).toBe(2);
    expect(() => saveParserRule(dataDir, customRule({ description: 'stale edit' }), 1)).toThrow(
      ParserRuleConflictError,
    );

    expect(setParserRuleEnabled(dataDir, 'local-news', false).enabled).toBe(false);
    expect(readParserRules(dataDir).find(({ rule }) => rule.id === 'local-news')?.enabled).toBe(
      false,
    );
    expect(JSON.parse(await readFile(join(dataDir, 'parser-rules.json'), 'utf8')).enabled).toEqual({
      'local-news': false,
    });
  });

  it('imports and exports custom rules, and rejects same-ID version/content conflicts', async () => {
    const source = await makeDirectory();
    const target = await makeDirectory();
    saveParserRule(source, customRule());
    const bundle = exportParserRules(source);
    expect(importParserRules(target, bundle).map(({ rule }) => rule.id)).toEqual(['local-news']);
    expect(exportParserRules(target)).toEqual(bundle);
    expect(() =>
      importParserRules(target, {
        schemaVersion: 1,
        rules: [customRule({ version: 2, name: 'Different rule' })],
      }),
    ).toThrow(ParserRuleConflictError);
  });

  it('removes custom rules and resets disabled built-ins to their default state', async () => {
    const dataDir = await makeDirectory();
    saveParserRule(dataDir, customRule());
    setParserRuleEnabled(dataDir, 'elllo-transcript', false);
    removeParserRule(dataDir, 'local-news');
    removeParserRule(dataDir, 'elllo-transcript');
    expect(readParserRules(dataDir).find(({ rule }) => rule.id === 'local-news')).toBeUndefined();
    expect(
      readParserRules(dataDir).find(({ rule }) => rule.id === 'elllo-transcript')?.enabled,
    ).toBe(true);
  });

  it('rejects invalid IDs, oversized selectors, and bundles over 1 MB', async () => {
    const dataDir = await makeDirectory();
    expect(() => saveParserRule(dataDir, customRule({ id: '../outside' }))).toThrow();
    expect(() =>
      saveParserRule(dataDir, customRule({ contentSelector: 'x'.repeat(2001) })),
    ).toThrow();
    expect(() =>
      importParserRules(dataDir, {
        schemaVersion: 1,
        rules: [customRule({ description: 'x'.repeat(1_050_000) })],
      }),
    ).toThrow('1 MB');
  });
});
