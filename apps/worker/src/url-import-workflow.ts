import { Readable } from 'node:stream';
import {
  resolveExamPackTrack,
  examPackGroup,
  examPackSections,
  examPackTrackTitle,
} from '@listening/contracts';
import type { Job, Runtime, VideoImportResult } from '@listening/runtime';
import {
  configuredSourceRegistry,
  importLinkFileType,
  importVideoAudio,
  importedMaterial,
  prepareDocument,
  readTextProcessingConfig,
  resolveExternalAudio,
  saveMedia,
  toSegments,
} from '@listening/runtime';
import {
  applyImportDocumentOptions,
  type ParsedDocument,
  type TextParserPort,
} from '@listening/materials';
import { importSource } from './source-jobs.js';
import {
  fetchAudio,
  fetchTranscript,
  fetchWebArticle,
  matchingConfiguredSource,
  parsePlainText,
  parseTranscriptBytes,
} from './url-import-source.js';
import {
  INPUT_SCHEMA,
  applyUrlImportRule,
  PAGE_AUDIO_WARNING,
  sha256,
  titleFromUrl,
  usefulSourceTitle,
  urlImportSourceItemId,
  type ArticleSource,
  type AudioSource,
  type ParsedUrlImport,
  type SelectedRule,
  type TranscriptSource,
  type UrlImportDependencies,
} from './url-import-types.js';

interface UrlImportContext {
  runtime: Runtime;
  job: Job;
  parser: TextParserPort;
  signal: AbortSignal;
  dependencies: UrlImportDependencies;
  input: ParsedUrlImport;
  sourceUrl: string;
  kind: ReturnType<typeof applyUrlImportRule>['kind'];
  channel: ReturnType<typeof applyUrlImportRule>['channel'];
  importRuleId: string | null;
}

interface WebImportStage {
  articleSource: ArticleSource | null;
  configuredAudio: AudioSource | null;
  sourceWarnings: string[];
  directResult?: Awaited<ReturnType<typeof importSource>>;
  episode?: NonNullable<ArticleSource['episodes']>[number];
}

interface MediaImportStage {
  audioSource: AudioSource | null;
  video?: VideoImportResult;
}

interface UrlImportProvenanceContext {
  context: UrlImportContext;
  sourceItemId: string;
  audioSource: AudioSource | null;
  transcriptSource: TranscriptSource | null;
  selectedRule: SelectedRule | null;
  video?: VideoImportResult;
}

export async function runUrlImportWorkflow(
  runtime: Runtime,
  job: Job,
  parser: TextParserPort,
  signal: AbortSignal,
  dependencies: UrlImportDependencies,
) {
  const {
    input,
    url: sourceUrl,
    kind,
    channel,
    ruleId: importRuleId,
  } = applyUrlImportRule(runtime, INPUT_SCHEMA.parse(job.input));
  const context: UrlImportContext = {
    runtime,
    job,
    parser,
    signal,
    dependencies,
    input,
    sourceUrl,
    kind,
    channel,
    importRuleId,
  };
  runtime.jobs.assertActive(job.id, job.runId);
  const web = await loadUrlWebSource(context);
  if (web.directResult) return web.directResult;
  const media = await loadUrlMedia(context, web);
  const transcript = await loadUrlTranscript(context, web, media);
  return commitUrlMaterial(context, web, media, transcript);
}

async function loadUrlWebSource(context: UrlImportContext): Promise<WebImportStage> {
  const { runtime, job, input, sourceUrl, signal, dependencies, parser } = context;
  const stage: WebImportStage = {
    articleSource: null,
    configuredAudio: null,
    sourceWarnings: [],
  };
  if (
    context.kind !== 'web' ||
    directTranscriptUrl(context) ||
    (input.audioUrl && input.transcriptUrl)
  )
    return stage;

  runtime.jobs.update(job.id, { stage: '安全读取网页正文' }, job.runId);
  stage.articleSource = await fetchWebArticle(runtime, sourceUrl, input.ruleId, {
    ...dependencies,
    signal,
  });
  runtime.jobs.assertActive(job.id, job.runId);
  const episodes = stage.articleSource.episodes;
  if (episodes)
    stage.episode = episodes.find((item) => item.audioUrl === input.audioUrl) ?? episodes[0];
  if (stage.articleSource.article.audioUrls.length || input.audioUrl) return stage;

  const sourceId = matchingConfiguredSource(runtime, stage.articleSource.url);
  if (!sourceId) return stage;
  const hasCustomInput =
    !!input.collectionId ||
    !!input.importRuleId ||
    !!input.title ||
    !!input.transcriptUrl ||
    !!input.ruleId ||
    !!input.audioUrl ||
    input.language !== 'en';
  if (!hasCustomInput) {
    runtime.jobs.update(job.id, { stage: '使用已配置来源规则导入课程媒体' }, job.runId);
    const importer = dependencies.configuredSourceImporter ?? importSource;
    const sourceJob = { ...job, input: { sourceId, sourceItemId: stage.articleSource.url } } as Job;
    stage.directResult = await importer(runtime, sourceJob, parser);
    return stage;
  }

  runtime.jobs.update(job.id, { stage: '查找已配置来源的嵌入音频' }, job.runId);
  try {
    const inspector =
      dependencies.configuredSourceInspector ??
      (async (configuredSourceId: string, sourceItemId: string, inspectSignal?: AbortSignal) => {
        const adapter = configuredSourceRegistry(runtime.dir).get(configuredSourceId);
        if (!adapter) throw new Error('来源规则不存在：' + configuredSourceId);
        return adapter.inspect(sourceItemId, inspectSignal);
      });
    const detail = await inspector(sourceId, stage.articleSource.url, signal);
    runtime.jobs.assertActive(job.id, job.runId);
    let audioUrl = detail.audioUrl;
    if (detail.audioKind === 'extractor') {
      runtime.jobs.update(job.id, { stage: '解析嵌入式播放器音频地址' }, job.runId);
      const resolver = dependencies.externalAudioResolver ?? resolveExternalAudio;
      audioUrl = (await resolver(audioUrl, { dataDir: runtime.dir })).url;
    }
    runtime.jobs.update(job.id, { stage: '下载来源规则识别的音频' }, job.runId);
    stage.configuredAudio = await fetchAudio(audioUrl, signal, dependencies);
    runtime.jobs.assertActive(job.id, job.runId);
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 240) : '无法识别来源音频。';
    stage.sourceWarnings.push('来源规则 ' + sourceId + ' 未能导入嵌入音频：' + detail);
  }
  return stage;
}

async function loadUrlMedia(
  context: UrlImportContext,
  web: WebImportStage,
): Promise<MediaImportStage> {
  const { runtime, job, input, sourceUrl, signal, dependencies } = context;
  let audioSource = web.configuredAudio;
  if (context.kind === 'video' && !input.audioUrl) {
    const videoImporter = dependencies.videoImporter ?? importVideoAudio;
    runtime.jobs.update(job.id, { stage: '解析视频音频与字幕' }, job.runId);
    const video = await videoImporter(sourceUrl, runtime.dir, {
      language: input.language,
      signal,
      fetcher: dependencies.fetcher,
      lookupAll: dependencies.lookupAll,
    });
    runtime.jobs.assertActive(job.id, job.runId);
    return {
      video,
      audioSource: {
        bytes: video.audio,
        filename: video.audioFilename,
        url: sourceUrl,
        durationMs: video.durationMs,
        video,
      },
    };
  }

  if (!audioSource) {
    const articleAudioUrls = web.articleSource?.article.audioUrls ?? [];
    const audioUrl =
      input.audioUrl ??
      web.episode?.audioUrl ??
      (context.kind === 'audio'
        ? sourceUrl
        : articleAudioUrls.length === 1
          ? articleAudioUrls[0]
          : undefined);
    if (audioUrl) {
      runtime.jobs.update(job.id, { stage: '安全下载并检查音频' }, job.runId);
      audioSource = await fetchAudio(audioUrl, signal, dependencies);
      runtime.jobs.assertActive(job.id, job.runId);
    }
  }
  return { audioSource };
}

function directTranscriptUrl({ input, sourceUrl, kind }: UrlImportContext): string | undefined {
  if (kind !== 'web') return undefined;
  return importLinkFileType(sourceUrl) === 'transcript' ||
    ['transcript', 'document'].includes(input.contentType ?? '')
    ? sourceUrl
    : undefined;
}

async function loadUrlTranscript(
  context: UrlImportContext,
  web: WebImportStage,
  media: MediaImportStage,
): Promise<TranscriptSource | null> {
  const { runtime, job, input, parser, signal, dependencies } = context;
  let transcript: TranscriptSource | null = null;
  const transcriptUrl =
    input.transcriptUrl ?? web.episode?.transcriptUrl ?? directTranscriptUrl(context);
  if (transcriptUrl) {
    runtime.jobs.update(job.id, { stage: '读取配套文字' }, job.runId);
    transcript = await fetchTranscript(
      runtime,
      transcriptUrl,
      parser,
      input.ruleId,
      signal,
      dependencies,
    );
    runtime.jobs.assertActive(job.id, job.runId);
  } else if (media.video?.caption && input.parsingOptions.preferSubtitles !== false) {
    const caption = media.video.caption;
    runtime.jobs.update(job.id, { stage: '解析视频字幕' }, job.runId);
    transcript = await parseTranscriptBytes(
      parser,
      caption.bytes,
      caption.url,
      caption.format,
      `caption.${caption.format}`,
      `yt-dlp-${caption.kind}`,
    );
    runtime.jobs.assertActive(job.id, job.runId);
  } else if (web.articleSource?.article.text.trim()) {
    const article = web.articleSource.article;
    runtime.jobs.update(job.id, { stage: '解析网页正文' }, job.runId);
    transcript = await parsePlainText(
      parser,
      article.text,
      web.articleSource.url,
      article.title,
      article.parser,
    );
    runtime.jobs.assertActive(job.id, job.runId);
  }
  if (!transcript?.document.text.trim()) return null;
  return {
    ...transcript,
    document: applyImportDocumentOptions(
      transcript.document,
      input.parsingOptions,
      readTextProcessingConfig(runtime),
    ),
  };
}

async function commitUrlMaterial(
  context: UrlImportContext,
  web: WebImportStage,
  mediaStage: MediaImportStage,
  transcriptSource: TranscriptSource | null,
) {
  const { runtime, job, input, sourceUrl, kind } = context;
  const { audioSource, video } = mediaStage;
  const examPack = resolveExamPackTrack(sourceUrl, input.audioUrl, input.transcriptUrl);
  const articleSource = web.articleSource;
  if (!audioSource && !transcriptSource) throw new Error('链接中没有可导入的音频或正文。');

  const title =
    input.title?.trim() ||
    usefulSourceTitle(web.episode?.title, sourceUrl) ||
    usefulSourceTitle(articleSource?.article.title, sourceUrl) ||
    usefulSourceTitle(video?.title, sourceUrl) ||
    titleFromUrl(sourceUrl);
  const selectedRule = articleSource?.selectedRule ?? null;
  const sourceItemId = urlImportSourceItemId({
    url: sourceUrl,
    kind,
    title: input.title ?? null,
    language: input.language,
    audioUrl: input.audioUrl ?? null,
    transcriptUrl: input.transcriptUrl ?? transcriptSource?.url ?? null,
    ruleId: selectedRule?.rule.id ?? input.ruleId ?? null,
    ruleVersion: selectedRule?.rule.version ?? null,
    ...(input.languageOptions.bilingualHandling ||
    Object.keys(input.parsingOptions).some((key) => key !== 'preferSubtitles')
      ? {
          bilingualHandling: input.languageOptions.bilingualHandling,
          parsingOptions: input.parsingOptions,
        }
      : {}),
    audioSha256: audioSource ? sha256(audioSource.bytes) : null,
    transcriptSha256: transcriptSource ? sha256(transcriptSource.bytes) : null,
  });
  const existing = importedMaterial(runtime, 'other', sourceItemId);
  if (existing) {
    if (input.collectionId)
      runtime.library.attachImportedMaterial(
        input.collectionId,
        existing.id,
        examPack ? examPackSections(examPack) : undefined,
      );
    return {
      materialId: existing.id,
      revisionId: existing.currentRevisionId,
      sourceUrl,
      sourceItemId,
      reused: true,
    };
  }

  const media = audioSource
    ? await saveMedia(
        runtime.dir,
        runtime.store,
        Readable.from([audioSource.bytes]),
        audioSource.filename,
        () => runtime.jobs.assertActive(job.id, job.runId),
      )
    : undefined;
  if (media) runtime.jobs.assertActive(job.id, job.runId);
  const commitDocument = transcriptSource
    ? await prepareDocument(runtime, transcriptSource.document)
    : undefined;
  runtime.jobs.assertActive(job.id, job.runId);
  const provenance = createUrlProvenance({
    context,
    sourceItemId,
    audioSource,
    transcriptSource,
    selectedRule,
    video,
  });
  const created = runtime.store.transaction(() => {
    runtime.jobs.assertActive(job.id, job.runId);
    const result = runtime.app.createMaterial({
      title,
      source: 'other',
      sourceItemId,
      sourceUrl,
      ...(examPack && {
        series: examPackGroup(examPack).title,
        chapter: examPackTrackTitle(examPack),
      }),
      language: input.language,
      importBilingualHandling: input.languageOptions.bilingualHandling,
      intendedUse: 'personal',
      mediaId: media?.id ?? null,
      durationMs: audioSource?.durationMs ?? media?.durationMs ?? null,
      ...(transcriptSource
        ? {
            initialText: transcriptSource.document.text,
            transcriptKind: 'provided' as const,
            initialSegments: initialTranscriptSegments(
              transcriptSource,
              input.parsingOptions.preferSubtitles === false ? undefined : video?.caption,
              context.input.transcriptUrl,
            ),
          }
        : {}),
    });
    if (result.revision && commitDocument) commitDocument(result.revision.id);
    if (input.collectionId)
      runtime.library.attachImportedMaterial(
        input.collectionId,
        result.material.id,
        examPack ? examPackSections(examPack) : undefined,
      );
    runtime.store.put('sourceEvidence', result.material.id, {
      ...provenance,
      materialId: result.material.id,
      audioMediaId: media?.id ?? null,
      ...(examPack && { examPack }),
    });
    if (kind === 'video' && media && !transcriptSource && input.parsingOptions.enableOcr !== false)
      runtime.jobs.enqueue('video_fetch', { materialId: result.material.id });
    return result;
  });

  const warnings = [
    ...(articleSource?.article.warnings ?? []).filter(
      (warning) => !audioSource || warning !== PAGE_AUDIO_WARNING,
    ),
    ...web.sourceWarnings,
    ...(video?.warnings ?? []),
  ];
  if (
    articleSource &&
    !web.episode &&
    articleSource.article.audioUrls.length > 1 &&
    !input.audioUrl
  )
    warnings.push(
      `网页中找到 ${articleSource.article.audioUrls.length} 个音频候选，请从预览中选择要导入的音频。`,
    );
  if (!audioSource && transcriptSource) warnings.push('材料只有文字，请在材料页附加音频。');
  if (audioSource && !transcriptSource) warnings.push('材料只有音频，请后续补充或转写正文。');
  if (kind === 'video' && media && !transcriptSource && input.parsingOptions.enableOcr !== false)
    warnings.push('未发现字幕轨，视频画面已加入处理任务，可离开本页；画面就绪后可手动试识别字幕。');
  return {
    materialId: created.material.id,
    revisionId: created.revision?.id,
    sourceUrl,
    sourceItemId,
    audioDurationMs: media?.durationMs ?? audioSource?.durationMs ?? null,
    parser: transcriptSource?.parser ?? null,
    parserRuleId: selectedRule?.rule.id ?? null,
    parserRuleVersion: selectedRule?.rule.version ?? null,
    ...(video ? videoResultFields(video) : {}),
    warnings,
    needsReview: true,
  };
}

function initialTranscriptSegments(
  transcript: TranscriptSource,
  nativeCaption: VideoImportResult['caption'] | undefined,
  transcriptUrl: string | undefined,
) {
  const segments = toSegments(transcript.document);
  if (!nativeCaption || transcriptUrl) return segments;
  return segments.map((segment) => ({
    ...segment,
    translationOrigin: {
      kind: 'caption_track' as const,
      trackLanguage: nativeCaption.trackLanguage,
    },
  }));
}

function createUrlProvenance({
  context,
  sourceItemId,
  audioSource,
  transcriptSource,
  selectedRule,
  video,
}: UrlImportProvenanceContext) {
  return {
    schemaVersion: 1,
    sourceUrl: context.sourceUrl,
    sourceItemId,
    kind: context.kind,
    audioUrl: audioSource?.url ?? null,
    transcriptUrl: transcriptSource?.url ?? null,
    parser: transcriptSource?.parser ?? null,
    parserRuleId: selectedRule?.rule.id ?? null,
    parserRuleVersion: selectedRule?.rule.version ?? null,
    importChannel: context.channel,
    importRuleId: context.importRuleId,
    importOptions: {
      contentType: context.input.contentType ?? null,
      language: context.input.languageOptions,
      parsingOptions: context.input.parsingOptions,
    },
    videoExtractor: video?.extractor ?? null,
    videoExtractorVersion: video?.extractorVersion ?? null,
    videoLanguage: video?.caption?.language ?? null,
    videoCaptionKind: video?.caption?.kind ?? null,
    videoCaptionProbe: video?.captionProbe ?? null,
    importedAt: new Date().toISOString(),
  };
}

function videoResultFields(video: VideoImportResult) {
  return {
    videoExtractor: video.extractor,
    videoExtractorVersion: video.extractorVersion,
    videoLanguage: video.caption?.language ?? null,
    videoCaptionKind: video.caption?.kind ?? null,
    videoCaptionProbe: video.captionProbe ?? null,
  };
}
