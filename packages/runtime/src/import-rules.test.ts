import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createRuntimeForTest } from '../../../tests/helpers/derived-data.js';
import {
  createImportRule,
  deleteImportRule,
  detectImportLink,
  duplicateImportRule,
  enableImportRule,
  listImportRules,
  resetImportRule,
  resolveImportRule,
  updateImportRule,
} from './import-rules.js';

it.each([
  ['https://b23.tv/abc123', 'bilibili'],
  ['BV1AqaE6kES6', 'bilibili'],
  ['AV1234', 'bilibili'],
  ['https://www.bilibili.com/video/av1234', 'bilibili'],
  ['https://youtu.be/oHg5SJYRHA0', 'youtube'],
  ['https://www.youtube.com/shorts/oHg5SJYRHA0', 'youtube'],
  ['https://m.youtube.com/watch?v=oHg5SJYRHA0', 'youtube'],
  ['https://www.youtube.com/@example', 'unknown'],
  ['https://bilibili.com.example.test/video/av1234', 'unknown'],
  ['https://example.test/podcast/example', 'podcast'],
  ['https://example.test/feed.xml', 'podcast'],
  ['https://example.test/recording.MP4?x=1', 'direct-media'],
  ['https://example.test/recording.vtt', 'transcript'],
  ['https://example.test/Cam19/Test%204/Part%202.mp3', 'cambridge'],
  ['https://example.test/TPO%2075/Lecture%203.srt', 'toefl'],
])('detects %s as %s', async (url, channel) => {
  // An empty record list is enough because detection never fetches the source.
  const runtime = { store: { list: () => [] } } as unknown as Awaited<
    ReturnType<typeof createRuntimeForTest>
  >;
  expect(detectImportLink(runtime, url).channel).toBe(channel);
});

it('applies a structured exam rule without changing the kind of a local or linked file', () => {
  const runtime = { store: { list: () => [] } } as unknown as Awaited<
    ReturnType<typeof createRuntimeForTest>
  >;
  expect(resolveImportRule(runtime, { channel: 'local', filename: 'Cam19T4S2.srt' })?.id).toBe(
    'cambridge',
  );
  expect(
    resolveImportRule(runtime, { channel: 'local', filename: 'TPO75/Lecture 3.mp3' })?.id,
  ).toBe('toefl');
  expect(detectImportLink(runtime, 'https://example.test/Cam19T4S2.mp3')).toMatchObject({
    ruleId: 'cambridge',
    channel: 'cambridge',
    kind: 'audio',
  });
  expect(detectImportLink(runtime, 'https://example.test/TPO75/Lecture%203.srt')).toMatchObject({
    ruleId: 'toefl',
    channel: 'toefl',
    kind: 'web',
  });
});

it('persists revisions and applies exact channel, host, and extension constraints', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-import-rules-'));
  let runtime = await createRuntimeForTest(dir);
  try {
    const rule = createImportRule(runtime, {
      name: 'French episodes',
      match: { channel: 'podcast', hosts: ['*.example.test'], extensions: ['.XML'] },
      options: { language: { sourceLanguage: 'fr' } },
    });
    const target = { channel: 'podcast' as const, url: 'https://a.example.test/feed.xml' };
    expect(resolveImportRule(runtime, target)?.id).toBe(rule.id);
    expect(resolveImportRule(runtime, { ...target, url: 'https://else.test/feed.xml' })?.id).toBe(
      'podcast',
    );
    expect(resolveImportRule(runtime, { ...target, url: 'https://a.example.test/rss/a' })?.id).toBe(
      'podcast',
    );
    const updated = updateImportRule(
      runtime,
      rule.id,
      { name: 'French lessons', match: rule.match, options: rule.options },
      1,
    );
    expect(updated.version).toBe(2);
    expect(() => updateImportRule(runtime, rule.id, rule, 1)).toThrow();
    expect(() => updateImportRule(runtime, 'podcast', rule)).toThrow(/只读/u);
    expect(() => deleteImportRule(runtime, 'podcast')).toThrow(/不能删除/u);
    expect(() => resetImportRule(runtime, rule.id)).toThrow(/内置/u);
    const duplicate = duplicateImportRule(runtime, 'podcast');
    expect(duplicate).toMatchObject({ origin: 'custom', enabled: true });
    deleteImportRule(runtime, duplicate.id);
    enableImportRule(runtime, 'podcast', false);
    expect(resetImportRule(runtime, 'podcast').enabled).toBe(true);
    enableImportRule(runtime, rule.id, false);
    runtime.store.close();
    runtime = await createRuntimeForTest(dir);
    expect(listImportRules(runtime, 'french lessons')).toMatchObject([
      { id: rule.id, enabled: false, version: 3 },
    ]);
    expect(resolveImportRule(runtime, target)?.id).toBe('podcast');
    expect(() => resolveImportRule(runtime, { ...target, importRuleId: rule.id })).toThrow(/停用/u);
    deleteImportRule(runtime, rule.id);
    expect(listImportRules(runtime, 'French')).toEqual([]);
  } finally {
    runtime.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
