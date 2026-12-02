import { Readable } from 'node:stream';
import { extname, join } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { safeFetch, type SourceCandidate, type SourceImport } from '@listening/sources';
import type { TextParserPort, TextParseInput } from '@listening/materials';
import type { MaterialSource } from '@listening/contracts';
import {
  importedMaterial,
  saveMedia,
  saveMediaFromPath,
  mediaTool,
  runTool,
  toSegments,
  prepareDocument,
  configuredSourceRegistry,
  resolveExternalAudio,
  type Runtime,
  type Job,
} from '@listening/runtime';
import { jobAbortScope } from './job-abort-scope.js';
const hosts = ['www.elllo.org', 'elllo.org', 'learnenglish.britishcouncil.org'];
export async function refreshSource(runtime: Runtime, job: Job) {
  const scope = jobAbortScope(runtime, job);
  try {
    return await refreshSourceCatalog(runtime, job, scope.signal);
  } finally {
    scope.close();
  }
}

async function refreshSourceCatalog(runtime: Runtime, job: Job, signal: AbortSignal) {
  const sourceId = String(job.input.sourceId);
  const adapter = configuredSourceRegistry(runtime.dir).get(sourceId);
  if (!adapter) throw new Error('没有配置该来源的解析规则：' + sourceId);
  runtime.jobs.update(job.id, { stage: '读取精选来源目录' }, job.runId);
  let candidates: SourceCandidate[];
  if (sourceId === 'elllo') {
    const categories = ['mixers', 'talks', 'views'] as const;
    const results = await Promise.allSettled(
      categories.map((category) => adapter.discover({ category }, null, signal)),
    );
    const unique = new Map<string, SourceCandidate>();
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      for (const candidate of result.value.items) {
        const current = unique.get(candidate.sourceItemId);
        if (current) current.metadata.listings += ',' + candidate.metadata.listing;
        else
          unique.set(candidate.sourceItemId, {
            ...candidate,
            metadata: { ...candidate.metadata, listings: candidate.metadata.listing },
          });
      }
    }
    candidates = results.every((result) => result.status === 'rejected')
      ? (await adapter.discover({}, null, signal)).items
      : [...unique.values()];
  } else {
    candidates = (await adapter.discover({}, null, signal)).items;
  }
  runtime.store.transaction(() => {
    runtime.jobs.assertActive(job.id, job.runId);
    for (const candidate of candidates) {
      runtime.store.put('candidates', sourceId + ':' + candidate.sourceItemId, {
        ...candidate,
        id: candidate.sourceItemId,
        url: candidate.sourceUrl,
        description: candidate.summary,
        transcriptAvailable: true,
        sourceId,
      });
    }
  });
  return { sourceId, count: candidates.length };
}
export async function importSource(runtime: Runtime, job: Job, parser: TextParserPort) {
  const scope = jobAbortScope(runtime, job);
  try {
    return await importSourceWithSignal(runtime, job, parser, scope.signal);
  } finally {
    scope.close();
  }
}

async function importSourceWithSignal(
  runtime: Runtime,
  job: Job,
  parser: TextParserPort,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const sourceId = String(job.input.sourceId),
    sourceItemId = String(job.input.sourceItemId);
  const existing = importedMaterial(runtime, sourceId, sourceItemId);
  const collectionId = typeof job.input.collectionId === 'string' ? job.input.collectionId : null;
  if (existing) {
    if (collectionId)
      runtime.store.transaction(() => {
        runtime.jobs.assertActive(job.id, job.runId);
        runtime.library.attachImportedMaterial(
          collectionId,
          existing.id,
          existing.series ? [existing.series] : undefined,
        );
      });
    return { materialId: existing.id, revisionId: existing.currentRevisionId, reused: true };
  }
  const adapter = configuredSourceRegistry(runtime.dir).get(sourceId);
  if (!adapter) throw new Error('没有配置该来源的解析规则：' + sourceId);
  runtime.jobs.update(job.id, { stage: '查找配套音频与原文' }, job.runId);
  const item = await adapter.import(sourceItemId, signal);
  runtime.jobs.update(job.id, { stage: '下载原文并解析' }, job.runId);
  const resource = item.documentResource;
  const textResource = await safeFetch(resource.url, {
    allowedHosts: item.allowedDocumentHosts ?? hosts,
    maxBytes: 50 * 1024 * 1024,
    timeoutMs: 60000,
    signal,
  });
  const parsed = await parser.parse({
    content: textResource.bytes,
    format: resource.format,
    filename: resource.filename,
    mimeType: resource.mimeType,
    sourceUrl: resource.url,
    contentSelector: resource.contentSelector,
    contentExcludeSelectors: resource.contentExcludeSelectors,
    pdfPages: resource.pdfPages,
    omitPdfLeadingHeadings: resource.omitPdfLeadingHeadings,
  } as TextParseInput);
  if (!parsed.text.trim()) throw new Error('来源原文无法解析，请手动导入文字');
  runtime.jobs.update(job.id, { stage: '下载并检查音频' }, job.runId);
  let audioUrl = item.audioUrl;
  let mediaHosts = item.allowedMediaHosts ?? hosts;
  let resolvedAudio: Awaited<ReturnType<typeof resolveExternalAudio>> | undefined;
  if (item.audioKind === 'extractor') {
    runtime.jobs.update(job.id, { stage: '解析课程播放器的主音频' }, job.runId);
    resolvedAudio = await resolveExternalAudio(item.audioUrl, { dataDir: runtime.dir, signal });
    audioUrl = resolvedAudio.url;
    mediaHosts = ['*.sndcdn.com', '*.soundcloud.com'];
    runtime.jobs.assertActive(job.id, job.runId);
  }
  const pathExtension = extname(new URL(audioUrl).pathname).toLowerCase();
  const extension = ['.mp3', '.m4a', '.wav', '.ogg', '.webm', '.mp4'].includes(pathExtension)
    ? pathExtension
    : resolvedAudio?.mimeType === 'audio/mp4'
      ? '.m4a'
      : '.mp3';
  const media = await saveSourceAudio(runtime, job, item, audioUrl, mediaHosts, extension, signal);
  runtime.jobs.assertActive(job.id, job.runId);
  const metadata = item.metadata as Record<string, unknown>;
  const commitDocument = await prepareDocument(runtime, parsed, {
    bytes: textResource.bytes,
    filename: resource.filename,
  });
  const result = runtime.store.transaction(() => {
    runtime.jobs.assertActive(job.id, job.runId);
    const created = runtime.app.createMaterial({
      title: item.title,
      source: sourceId as MaterialSource,
      sourceItemId,
      sourceUrl: item.sourceUrl,
      series: typeof metadata.series === 'string' ? metadata.series : null,
      chapter:
        typeof metadata.part === 'number'
          ? `${metadata.exam === 'ielts' ? 'Part' : 'Practice Set'} ${metadata.part}`
          : null,
      difficulty: typeof metadata.difficulty === 'string' ? metadata.difficulty : null,
      intendedUse: 'personal',
      mediaId: media.id,
      durationMs: media.durationMs,
      initialText: parsed.text,
      initialSegments: toSegments(parsed),
    });
    if (created.revision) commitDocument(created.revision.id);
    if (collectionId)
      runtime.library.attachImportedMaterial(
        collectionId,
        created.material.id,
        created.material.series ? [created.material.series] : undefined,
      );
    if (typeof metadata.exam === 'string')
      runtime.store.put('sourceEvidence', created.material.id, {
        kind: 'official_exam',
        sourceId,
        sourceItemId,
        sourceUrl: item.sourceUrl,
        audioUrl: item.audioUrl,
        additionalAudioUrls: item.additionalAudioUrls,
        transcriptUrl: resource.url,
        attribution: item.attribution,
        pdfPages: resource.pdfPages,
        ...metadata,
      });
    return created;
  });
  return {
    materialId: result.material.id,
    revisionId: result.revision?.id,
    sourceUrl: item.sourceUrl,
    audioDurationMs: media.durationMs,
    sourceRuleId: item.metadata.profileId,
    sourceRuleRevision: item.metadata.profileRevision,
    ...(resolvedAudio
      ? { audioExtractor: resolvedAudio.extractor, audioExtractorVersion: resolvedAudio.version }
      : {}),
    needsReview: true,
  };
}

async function saveSourceAudio(
  runtime: Runtime,
  job: Job,
  item: SourceImport,
  audioUrl: string,
  allowedHosts: string[],
  extension: string,
  signal: AbortSignal,
) {
  const active = () => runtime.jobs.assertActive(job.id, job.runId);
  const fetchAudio = (url: string, maxBytes: number) =>
    safeFetch(url, { allowedHosts, maxBytes, timeoutMs: 120000, signal });
  const otherClips = item.additionalAudioUrls ?? [];
  if (!otherClips.length) {
    const audio = await fetchAudio(audioUrl, 256 * 1024 * 1024);
    return saveMedia(
      runtime.dir,
      runtime.store,
      Readable.from([audio.bytes]),
      'source' + extension,
      active,
      signal,
    );
  }

  const ffmpeg = mediaTool('ffmpeg', runtime.dir);
  const scratch = await mkdtemp(join(runtime.dir, 'tmp', 'source-audio-'));
  try {
    const list: string[] = [];
    let remainingBytes = 256 * 1024 * 1024;
    for (const [index, url] of [audioUrl, ...otherClips].entries()) {
      active();
      if (remainingBytes <= 0) throw new Error('来源音频超过大小限制');
      const audio = await fetchAudio(url, remainingBytes);
      if (!audio.contentType?.startsWith('audio/')) throw new Error('来源没有返回音频');
      remainingBytes -= audio.bytes.byteLength;
      const name = `clip-${index}.mp3`;
      await writeFile(join(scratch, name), audio.bytes);
      const clipPath = join(scratch, name).replaceAll('\\', '/').replaceAll("'", "'\\''");
      list.push(`file '${clipPath}'`);
    }
    const manifest = join(scratch, 'clips.txt');
    const output = join(scratch, 'source.mp3');
    await writeFile(manifest, list.join('\n'));
    active();
    await runTool(
      ffmpeg,
      [
        '-nostdin',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-protocol_whitelist',
        'file',
        '-i',
        manifest,
        '-c:a',
        'copy',
        output,
      ],
      120000,
      signal,
    );
    return await saveMediaFromPath(
      runtime.dir,
      runtime.store,
      output,
      'source.mp3',
      active,
      signal,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
