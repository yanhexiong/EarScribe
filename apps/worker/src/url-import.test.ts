import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultTextParser } from '@listening/materials';
import type { VideoCaptionProbeResult } from '@listening/contracts';
import { builtInSourceProfiles } from '@listening/sources';
import {
  createImportRule,
  saveParserRule,
  type Runtime,
  type VideoImportResult,
} from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import type { Job, JobStatus } from '@listening/runtime';
import { importUrl, previewWebImport, type UrlImportDependencies } from './url-import.js';

const directories: string[] = [];
const runtimes: Runtime[] = [];

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'listening-url-import-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) runtime.store.close();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const lookupAll = async () => [{ address: '93.184.216.34', family: 4 as const }];

function responseFor(url: string): Response {
  if (url.endsWith('/transcript.txt'))
    return new Response('A separate transcript paragraph for careful listening.', {
      headers: { 'content-type': 'text/plain' },
    });
  if (url.endsWith('/transcript-alt.txt'))
    return new Response('A different transcript paragraph for another material.', {
      headers: { 'content-type': 'text/plain' },
    });
  return new Response(
    `<html><head><title>Listening notes</title></head><body><nav>Navigation</nav>
      <article><h1>Listening notes</h1><p>${'A useful article paragraph about listening practice. '.repeat(150)}</p></article>
      <footer>Footer</footer></body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

async function makeRuntime(dataDir: string): Promise<Runtime> {
  const runtime = await createRuntime(dataDir);
  runtimes.push(runtime);
  vi.spyOn(runtime.jobs, 'assertActive').mockImplementation((id, runId) => {
    if (id !== 'url-job' || runId !== 'run-1') throw new Error('Inactive test job');
    return undefined;
  });
  vi.spyOn(runtime.jobs, 'update').mockImplementation(() => {});
  vi.spyOn(runtime.jobs, 'enqueue');
  return runtime;
}

function makeJob(input: Record<string, unknown>): Job {
  return {
    id: 'url-job',
    type: 'url_import',
    status: 'running' as JobStatus,
    stage: 'test',
    input,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    runId: 'run-1',
    attempts: 1,
    checkpoints: {},
    inputVersion: 1,
    runAttempt: 1,
    history: [],
    events: [],
  };
}

function silentWav(): ArrayBuffer {
  const dataBytes = 16_000;
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + dataBytes, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(dataBytes, 40);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function videoWithBilingualCaption(url: string): VideoImportResult {
  return {
    audio: new Uint8Array(silentWav()),
    audioFilename: 'fixture.wav',
    durationMs: 1000,
    title: 'Synthetic bilingual video',
    extractor: 'bilibili',
    extractorVersion: 'fixture',
    sourceUrl: url,
    caption: {
      bytes: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nYeah.\n对。\n'),
      format: 'srt',
      language: 'zh-Hans',
      kind: 'manual',
      trackLanguage: 'zh-Hans',
      bucket: 'subtitles',
      url: 'https://www.bilibili.com/video/BV1fixture/captions/zh-Hans.srt',
    },
    warnings: [],
  };
}

describe('URL import workflow', () => {
  it('does not commit a material when cancellation happens during page download', async () => {
    const dataDir = await makeDirectory();
    const runtime = await createRuntime(dataDir);
    runtimes.push(runtime);
    const queued = runtime.jobs.enqueue('url_import', {
      url: 'https://news.example.test/story',
      kind: 'web',
    });
    const job = runtime.jobs.claim()!;
    const fetcher = vi.fn(async () => {
      runtime.jobs.cancel(queued.id);
      return responseFor('https://news.example.test/story');
    });

    await expect(
      importUrl(runtime, job, createDefaultTextParser(), { fetcher, lookupAll }),
    ).rejects.toThrow('执行权');

    expect(fetcher).toHaveBeenCalledOnce();
    expect(runtime.store.readFullSnapshot().materials).toHaveLength(0);
  });

  it('queues picture download for a video without captions, but never starts model recognition', async () => {
    const dataDir = await makeDirectory();
    await mkdir(join(dataDir, 'tmp'), { recursive: true });
    await mkdir(join(dataDir, 'media'), { recursive: true });
    const runtime = await makeRuntime(dataDir);
    const output = await importUrl(
      runtime,
      makeJob({ url: 'https://www.bilibili.com/video/BV1fixture', kind: 'video' }),
      createDefaultTextParser(),
      {
        videoImporter: async (url) => ({
          audio: new Uint8Array(silentWav()),
          audioFilename: 'fixture.wav',
          durationMs: 1000,
          title: 'Synthetic LTT video',
          extractor: 'bilibili',
          extractorVersion: 'fixture',
          sourceUrl: url,
          caption: null,
          warnings: [],
        }),
      },
    );
    expect(runtime.jobs.enqueue).toHaveBeenCalledExactlyOnceWith('video_fetch', {
      materialId: output.materialId,
    });
    expect('warnings' in output && output.warnings).toContain(
      '未发现字幕轨，视频画面已加入处理任务，可离开本页；画面就绪后可手动试识别字幕。',
    );
  });

  it('records native bilingual platform-caption provenance, but keeps explicit transcript files distinct', async () => {
    const dataDir = await makeDirectory();
    await mkdir(join(dataDir, 'tmp'), { recursive: true });
    await mkdir(join(dataDir, 'media'), { recursive: true });
    const runtime = await makeRuntime(dataDir);
    const url = 'https://www.bilibili.com/video/BV1fixture';
    const videoImporter = async (sourceUrl: string) => videoWithBilingualCaption(sourceUrl);
    const native = await importUrl(
      runtime,
      makeJob({ url, kind: 'video' }),
      createDefaultTextParser(),
      { videoImporter, lookupAll },
    );
    const nativeTranslations = runtime.store.read({
      aggregate: 'revision',
      id: native.revisionId!,
    }).translations;
    expect(nativeTranslations).toMatchObject([
      {
        text: '对。',
        source: 'subtitle',
        origin: { kind: 'caption_track', trackLanguage: 'zh-Hans' },
      },
    ]);

    const explicit = await importUrl(
      runtime,
      makeJob({
        url,
        kind: 'video',
        title: 'Explicit transcript',
        transcriptUrl: 'https://www.bilibili.com/video/BV1fixture/explicit.srt',
      }),
      createDefaultTextParser(),
      {
        videoImporter,
        lookupAll,
        fetcher: async () =>
          new Response('1\n00:00:00,000 --> 00:00:01,000\nYeah.\n对。\n', {
            headers: { 'content-type': 'text/plain' },
          }),
      },
    );
    const explicitTranslations = runtime.store.read({
      aggregate: 'revision',
      id: explicit.revisionId!,
    }).translations;
    expect(explicitTranslations).toMatchObject([
      {
        text: '对。',
        source: 'subtitle',
        origin: { kind: 'subtitle_file', fileName: 'explicit.srt' },
      },
    ]);
  });
  it('previews at most 5000 characters and applies an explicitly selected rule', async () => {
    const dataDir = await makeDirectory();
    const runtime = await makeRuntime(dataDir);
    saveParserRule(dataDir, {
      id: 'news-body',
      name: 'News article',
      description: '',
      version: 1,
      hosts: ['news.example.test'],
      contentSelector: 'article',
      titleSelector: 'h1',
      excludeSelectors: ['footer'],
    });

    const result = await previewWebImport(
      runtime,
      { url: 'https://news.example.test/story', ruleId: 'news-body' },
      { fetcher: async (input) => responseFor(String(input)), lookupAll },
    );

    expect(result.parser).toBe('selector-rule');
    expect(result.ruleId).toBe('news-body');
    expect(result.title).toBe('Listening notes');
    expect(result.text.length).toBe(5000);
    expect(result.textCharacters).toBeGreaterThan(5000);
  });

  it('uses yt-dlp metadata for a video title without downloading media', async () => {
    const dataDir = await makeDirectory();
    const runtime = await makeRuntime(dataDir);
    const probe: NonNullable<UrlImportDependencies['videoMetadataProbe']> = vi.fn(
      async () =>
        ({
          sourceUrl: 'https://www.youtube.com/watch?v=lesson-1',
          title: 'A real lesson title',
          extractor: 'youtube',
          extractorVersion: 'test',
          requestedLanguage: 'en',
          status: 'discovered',
          diagnostic: 'Found captions.',
          inventory: [],
          selected: null,
        }) satisfies VideoCaptionProbeResult,
    );
    const fetcher = vi.fn();

    const result = await previewWebImport(
      runtime,
      { url: 'https://www.youtube.com/watch?v=lesson-1', kind: 'auto' },
      {
        fetcher: fetcher as typeof fetch,
        lookupAll,
        videoMetadataProbe: probe,
      },
    );

    expect(result).toMatchObject({
      title: 'A real lesson title',
      text: '',
      contentKind: 'video_metadata',
      parser: 'youtube metadata',
    });
    expect(probe).toHaveBeenCalledWith(
      'https://www.youtube.com/watch?v=lesson-1',
      dataDir,
      expect.objectContaining({ language: 'en' }),
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses a real page heading over a domain placeholder and falls back to the URL path otherwise', async () => {
    const dataDir = await makeDirectory();
    const runtime = await makeRuntime(dataDir);
    saveParserRule(dataDir, {
      id: 'lesson-title',
      name: 'Lesson title',
      description: '',
      version: 1,
      hosts: ['news.example.test'],
      contentSelector: 'article',
      titleSelector: 'h1',
      excludeSelectors: [],
    });
    const realTitleHtml =
      '<html><head><title>news.example.test</title></head><body><article><h1>Rainy day conversation</h1><p>' +
      'A useful article paragraph about a rainy day conversation. '.repeat(3) +
      '</p></article></body></html>';
    const result = await previewWebImport(
      runtime,
      { url: 'https://news.example.test/story/lesson-one', ruleId: 'lesson-title' },
      {
        fetcher: async () =>
          new Response(realTitleHtml, { headers: { 'content-type': 'text/html' } }),
        lookupAll,
      },
    );
    expect(result.title).toBe('Rainy day conversation');

    const fallbackHtml =
      '<html><head><title>news.example.test</title></head><body><article><p>' +
      'A useful article paragraph without a real title. '.repeat(4) +
      '</p></article></body></html>';
    const fallback = await previewWebImport(
      runtime,
      { url: 'https://news.example.test/story/lesson-two' },
      {
        fetcher: async () =>
          new Response(fallbackHtml, { headers: { 'content-type': 'text/html' } }),
        lookupAll,
      },
    );
    expect(fallback.title).toBe('lesson two');
  });

  it('imports pure webpage text, commits provenance with the material, and reuses a retry', async () => {
    const dataDir = await makeDirectory();
    const runtime = await makeRuntime(dataDir);
    const fetcher = vi.fn(async (input: RequestInfo | URL) => responseFor(String(input)));
    const parser = createDefaultTextParser();
    const job = makeJob({ url: 'https://news.example.test/story', kind: 'web' });

    const first = await importUrl(runtime, job, parser, { fetcher, lookupAll });
    const retry = await importUrl(runtime, job, parser, { fetcher, lookupAll });

    expect(first).toMatchObject({ needsReview: true, parser: 'readability' });
    expect(retry).toMatchObject({ materialId: first.materialId, reused: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(Boolean(runtime.store.get('sourceEvidence', first.materialId))).toBe(true);
  });

  it('does not reuse an import with a different paired transcript URL or text', async () => {
    const dataDir = await makeDirectory();
    const runtime = await makeRuntime(dataDir);
    const fetcher = async (input: RequestInfo | URL) => responseFor(String(input));
    const parser = createDefaultTextParser();
    const first = await importUrl(
      runtime,
      makeJob({
        url: 'https://news.example.test/story',
        kind: 'web',
        transcriptUrl: 'https://news.example.test/transcript.txt',
      }),
      parser,
      { fetcher, lookupAll },
    );
    const second = await importUrl(
      runtime,
      makeJob({
        url: 'https://news.example.test/story',
        kind: 'web',
        transcriptUrl: 'https://news.example.test/transcript-alt.txt',
      }),
      parser,
      { fetcher, lookupAll },
    );

    expect(second.materialId).not.toBe(first.materialId);
  });

  it('uses a matching configured source profile for embedded media without website-specific checks', async () => {
    const dataDir = await makeDirectory();
    const runtime = await makeRuntime(dataDir);
    const profile = structuredClone(builtInSourceProfiles[0]!);
    profile.id = 'sample-podcast';
    profile.title = 'Sample podcast';
    profile.baseUrl = 'https://podcasts.example.test';
    profile.allowedHosts = ['podcasts.example.test'];
    profile.itemPathPattern = '^/episodes/[0-9]+\\.html$';
    profile.listings = Object.fromEntries(
      Object.keys(profile.listings).map((key) => [key, 'https://podcasts.example.test/list']),
    );
    await writeFile(
      join(dataDir, 'source-rules.json'),
      JSON.stringify({
        schemaVersion: 1,
        profiles: [profile],
      }),
    );
    const sourceUrl = 'https://podcasts.example.test/episodes/42.html';
    saveParserRule(dataDir, {
      id: 'podcast-transcript',
      name: 'Podcast transcript',
      description: '',
      version: 1,
      hosts: ['podcasts.example.test'],
      contentSelector: 'article',
      titleSelector: 'h1',
      excludeSelectors: ['footer'],
    });
    await mkdir(join(dataDir, 'tmp'), { recursive: true });
    await mkdir(join(dataDir, 'media'), { recursive: true });
    const trackUrl = 'https://api.soundcloud.com/tracks/246481258';
    const audioUrl = 'https://media.example.test/audio.wav';
    const inspector = vi.fn(async () => ({ audioUrl: trackUrl, audioKind: 'extractor' as const }));
    const resolver = vi.fn(async () => ({
      url: audioUrl,
      mimeType: 'audio/wav',
      extractor: 'soundcloud',
      version: '2026.08.19',
    }));
    const importer = vi.fn();
    const fetcher = async (input: RequestInfo | URL) =>
      String(input) === audioUrl
        ? new Response(silentWav(), { headers: { 'content-type': 'audio/wav' } })
        : responseFor(String(input));
    const preview = await previewWebImport(
      runtime,
      { url: sourceUrl, ruleId: 'podcast-transcript' },
      { fetcher, lookupAll },
    );

    const result = await importUrl(
      runtime,
      makeJob({
        url: sourceUrl,
        kind: 'web',
        title: 'Custom episode title',
        ruleId: 'podcast-transcript',
        transcriptUrl: 'https://podcasts.example.test/transcript.txt',
        language: 'fr',
      }),
      createDefaultTextParser(),
      {
        fetcher,
        lookupAll,
        configuredSourceInspector: inspector,
        externalAudioResolver: resolver,
        configuredSourceImporter: importer,
      },
    );

    expect(result).toMatchObject({
      parserRuleId: 'podcast-transcript',
      audioDurationMs: 1000,
      warnings: [],
    });
    expect(preview.warnings).toContain(
      '导入时会按已配置来源规则提取嵌入音频，无法提取时可手动附加。',
    );
    expect(preview.warnings).not.toContain('没有从正文规则中确认主音频，请单独附加音频。');
    expect(inspector).toHaveBeenCalledWith('sample-podcast', sourceUrl, expect.any(AbortSignal));
    expect(resolver).toHaveBeenCalledWith(trackUrl, { dataDir });
    expect(importer).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().materials[0]).toMatchObject({
      title: 'Custom episode title',
      language: 'fr',
      mediaId: expect.any(String),
    });
  });
});

it('rejects plain HTML at link-preview entry while retaining direct transcript files', async () => {
  const runtime = await makeRuntime(await makeDirectory());
  const dependencies = {
    fetcher: async (input: RequestInfo | URL) => responseFor(String(input)),
    lookupAll,
    requireImportableLink: true,
  };
  await expect(
    previewWebImport(runtime, { url: 'https://example.test/story' }, dependencies),
  ).rejects.toThrow(/没有可导入的媒体/u);
  await expect(
    previewWebImport(runtime, { url: 'https://example.test/transcript.txt' }, dependencies),
  ).resolves.toMatchObject({
    channel: 'transcript',
    contentKind: 'transcript',
    text: expect.stringContaining('separate transcript'),
  });
  const result = await importUrl(
    runtime,
    makeJob({ url: 'https://example.test/transcript.txt' }),
    createDefaultTextParser(),
    dependencies,
  );
  const state = runtime.store.read({ aggregate: 'material', id: result.materialId });
  expect(state.materialRevisions[0]?.correctedText).toContain('separate transcript');
});

it('applies an import rule to a selected feed episode and its paired transcript', async () => {
  const dir = await makeDirectory();
  await mkdir(join(dir, 'media'), { recursive: true });
  const runtime = await makeRuntime(dir);
  const url = 'https://example.test/feed.rss';
  const audioUrl = 'https://example.test/second.wav';
  const importRuleId = createImportRule(runtime, {
    name: 'French feed',
    match: { channel: 'podcast', hosts: ['example.test'] },
    options: { language: { sourceLanguage: 'fr' } },
  }).id;
  const fetcher = vi.fn(async (value: RequestInfo | URL) => {
    const request = String(value);
    if (request === url)
      return new Response(
        '<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel>' +
          '<item><title>Episode one</title><enclosure url="/first.wav" type="audio/wav"/></item>' +
          '<item><title>Episode two</title><enclosure url="/second.wav" type="audio/wav"/>' +
          '<podcast:transcript url="/transcript-alt.txt"/></item></channel></rss>',
        { headers: { 'content-type': 'application/rss+xml' } },
      );
    if (request === audioUrl)
      return new Response(silentWav(), { headers: { 'content-type': 'audio/wav' } });
    return responseFor(request);
  });
  const preview = await previewWebImport(
    runtime,
    { url, audioUrl, importRuleId },
    { fetcher, lookupAll },
  );
  expect(preview).toMatchObject({
    contentKind: 'podcast',
    title: 'Episode two',
    importRuleId,
    audioUrls: ['https://example.test/first.wav', audioUrl],
  });
  const result = await importUrl(
    runtime,
    makeJob({ url, audioUrl, importRuleId }),
    createDefaultTextParser(),
    { fetcher, lookupAll },
  );
  const state = runtime.store.read({ aggregate: 'material', id: result.materialId });
  expect(state.materials[0]).toMatchObject({ title: 'Episode two', language: 'fr' });
  expect(state.materialRevisions[0]?.correctedText).toContain('different transcript');
});
