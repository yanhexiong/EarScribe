import type { UrlImportInput, WebImportPreview } from '@listening/contracts';
import { DomainError } from '@listening/domain';
import type { Job, Runtime } from '@listening/runtime';
import { importLinkFileType, probeVideoCaptions } from '@listening/runtime';
import type { TextParserPort } from '@listening/materials';
import {
  fetchLinkText,
  fetchWebArticle,
  htmlLinkResponse,
  matchingConfiguredSource,
} from './url-import-source.js';
import { runUrlImportWorkflow } from './url-import-workflow.js';
import {
  INPUT_SCHEMA,
  MAX_PREVIEW_CHARACTERS,
  applyUrlImportRule,
  PAGE_AUDIO_WARNING,
  titleFromUrl,
  usefulSourceTitle,
  type UrlImportDependencies as UrlImportDependenciesType,
} from './url-import-types.js';

export type { UrlImportDependencies } from './url-import-types.js';

export async function previewWebImport(
  runtime: Runtime,
  input: Omit<UrlImportInput, 'kind'> & { kind?: UrlImportInput['kind'] },
  dependencies: Pick<
    UrlImportDependenciesType,
    'signal' | 'fetcher' | 'lookupAll' | 'videoMetadataProbe'
  > & { requireImportableLink?: boolean } = {},
): Promise<WebImportPreview> {
  const applied = applyUrlImportRule(runtime, INPUT_SCHEMA.parse(input));
  const { url: sourceUrl, kind, channel, ruleId: importRuleId } = applied;
  const metadataFields = { channel, importRuleId };
  if (kind === 'video') {
    const probe = dependencies.videoMetadataProbe ?? probeVideoCaptions;
    try {
      const metadata = await probe(sourceUrl, runtime.dir, {
        language: applied.input.language,
        signal: dependencies.signal,
        fetcher: dependencies.fetcher,
        lookupAll: dependencies.lookupAll,
      });
      const title = usefulSourceTitle(metadata.title, sourceUrl) ?? titleFromUrl(sourceUrl);
      return {
        ...metadataFields,
        url: metadata.sourceUrl || sourceUrl,
        title,
        text: '',
        textCharacters: 0,
        contentKind: 'video_metadata',
        videoCaptions: { status: metadata.status, trackCount: metadata.inventory.length },
        audioUrls: [],
        parser: `${metadata.extractor} metadata`,
        ruleId: null,
        warnings:
          metadata.status === 'discovered'
            ? ['已读取视频标题和字幕目录；预览不会下载视频或音频。']
            : [metadata.diagnostic, '视频标题来自平台元数据；预览不会下载视频或音频。'],
      };
    } catch (error) {
      dependencies.signal?.throwIfAborted();
      const detail = error instanceof Error ? error.message.slice(0, 200) : '元信息读取失败';
      return {
        ...metadataFields,
        url: sourceUrl,
        title: titleFromUrl(sourceUrl),
        text: '',
        textCharacters: 0,
        contentKind: 'video_metadata',
        videoCaptions: { status: 'unavailable', trackCount: 0 },
        audioUrls: [],
        parser: 'URL fallback',
        ruleId: null,
        warnings: [`无法读取视频元信息：${detail}。当前显示网址名称，导入任务会再次尝试。`],
      };
    }
  }
  if (kind === 'audio')
    return {
      ...metadataFields,
      url: sourceUrl,
      title: titleFromUrl(sourceUrl),
      text: '',
      textCharacters: 0,
      contentKind: 'media_url',
      audioUrls: [input.audioUrl ?? sourceUrl],
      parser: 'URL filename',
      ruleId: null,
      warnings: ['此链接指向音频文件；预览只根据网址生成标题，不会下载音频。'],
    };

  const explicitTranscript =
    input.transcriptUrl ??
    (importLinkFileType(sourceUrl) === 'transcript' ||
    ['transcript', 'document'].includes(applied.input.contentType ?? '')
      ? sourceUrl
      : undefined);
  if (explicitTranscript) {
    const binaryDocument = /\.(?:pdf|epub|docx|pptx)(?:$|\?)/iu.test(explicitTranscript);
    const response = binaryDocument
      ? undefined
      : await fetchLinkText(explicitTranscript, dependencies);
    const contentType = response?.response.contentType ?? '';
    const metadataOnly =
      !response ||
      htmlLinkResponse(response.text, contentType) ||
      /^(?:application\/(?:pdf|epub\+zip|octet-stream)|(?:video|audio|image)\/)/iu.test(
        contentType,
      );
    const text = metadataOnly ? '' : response.text.trim();
    return {
      ...metadataFields,
      url: sourceUrl,
      title: titleFromUrl(explicitTranscript),
      text: text.slice(0, MAX_PREVIEW_CHARACTERS),
      textCharacters: text.length,
      contentKind: 'transcript',
      audioUrls: input.audioUrl ? [input.audioUrl] : [],
      parser: 'transcript-link',
      ruleId: null,
      warnings: metadataOnly ? ['导入任务将读取并解析此原文链接。'] : [],
    };
  }

  const articleSource = await fetchWebArticle(runtime, sourceUrl, input.ruleId, dependencies);
  const { article, episodes } = articleSource;
  if (episodes) {
    const episode = episodes.find((item) => item.audioUrl === input.audioUrl) ?? episodes[0]!;
    return {
      channel: 'podcast',
      importRuleId,
      url: articleSource.url,
      title: episode.title || titleFromUrl(sourceUrl),
      text: '',
      textCharacters: 0,
      contentKind: 'podcast',
      audioUrls: article.audioUrls,
      episodes,
      parser: article.parser,
      ruleId: null,
      warnings: ['请选择一集音频，默认导入订阅源中的第一集。'],
    };
  }
  const configuredSource = matchingConfiguredSource(runtime, articleSource.url);
  const plainText = article.parser === 'plain-text';
  if (
    dependencies.requireImportableLink &&
    !plainText &&
    !configuredSource &&
    !article.audioUrls.length &&
    !input.audioUrl
  )
    throw new DomainError(
      'validation_error',
      '此网页没有可导入的媒体。请选择视频、播客、媒体直链、原文文件链接或本地文件。',
    );
  const text = article.text.slice(0, MAX_PREVIEW_CHARACTERS);
  const warnings = [...article.warnings];
  if (article.audioUrls.length === 0 && configuredSource) {
    const index = warnings.indexOf(PAGE_AUDIO_WARNING);
    if (index >= 0) warnings.splice(index, 1);
    warnings.push('导入时会按已配置来源规则提取嵌入音频，无法提取时可手动附加。');
  }
  if (
    (!dependencies.requireImportableLink || plainText) &&
    article.text.length > MAX_PREVIEW_CHARACTERS
  )
    warnings.push(`预览仅显示前 ${MAX_PREVIEW_CHARACTERS} 字，完整正文仍会在导入时处理。`);
  return {
    ...metadataFields,
    ...(plainText && channel === 'unknown' ? { channel: 'transcript' as const } : {}),
    url: articleSource.url,
    title: usefulSourceTitle(article.title, articleSource.url) ?? titleFromUrl(articleSource.url),
    text: dependencies.requireImportableLink && !plainText ? '' : text,
    textCharacters: article.text.length,
    contentKind: plainText ? 'transcript' : 'webpage',
    audioUrls: article.audioUrls,
    parser: article.parser,
    ruleId: article.ruleId,
    warnings,
  };
}

export async function importUrl(
  runtime: Runtime,
  job: Job,
  parser: TextParserPort,
  dependencies: UrlImportDependenciesType = {},
) {
  const { signal, stop } = monitorLease(runtime, job, dependencies.signal);
  try {
    return await runUrlImportWorkflow(runtime, job, parser, signal, dependencies);
  } finally {
    stop();
  }
}

function monitorLease(
  runtime: Runtime,
  job: Job,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; stop: () => void } {
  const controller = new AbortController();
  runtime.jobs.assertActive(job.id, job.runId);
  const monitor = setInterval(() => {
    try {
      runtime.jobs.assertActive(job.id, job.runId);
    } catch (error) {
      controller.abort(error);
    }
  }, 500);
  monitor.unref?.();
  return {
    signal: externalSignal
      ? AbortSignal.any([controller.signal, externalSignal])
      : controller.signal,
    stop: () => clearInterval(monitor),
  };
}
