import type { TextParserPort, TextParseInput } from '@listening/materials';
import {
  configuredSourceRegistry,
  externalAudioLimits,
  parserRuleMatchesHost,
  readParserRules,
  type Runtime,
  type VideoImportResult,
} from '@listening/runtime';
import {
  hostMatches,
  parseArticle,
  readPodcastFeed,
  safeFetch,
  safeFetchText,
  type SourceAdapter,
} from '@listening/sources';
import {
  allowedHostsForUrl,
  filenameForAudio,
  filenameFromUrl,
  formatFromUrl,
  MAX_DOCUMENT_BYTES,
  normalizeUrl,
  ruleHostScore,
  type ArticleSource,
  type AudioSource,
  type SelectedRule,
  type TranscriptSource,
  type UrlImportDependencies,
} from './url-import-types.js';

export async function fetchWebArticle(
  runtime: Runtime,
  inputUrl: string,
  requestedRuleId: string | undefined,
  dependencies: Pick<UrlImportDependencies, 'signal' | 'fetcher' | 'lookupAll'>,
): Promise<ArticleSource> {
  const response = await fetchLinkText(inputUrl, dependencies);
  return parseLinkArticle(runtime, response, requestedRuleId);
}

export async function fetchLinkText(
  value: string,
  dependencies: Pick<UrlImportDependencies, 'signal' | 'fetcher' | 'lookupAll'>,
) {
  const url = normalizeUrl(value);
  return safeFetchText(url, {
    allowedHosts: allowedHostsForUrl(url),
    maxBytes: MAX_DOCUMENT_BYTES,
    timeoutMs: 60_000,
    signal: dependencies.signal,
    accept:
      'text/html,application/xhtml+xml,application/rss+xml,application/atom+xml,text/plain;q=0.8,*/*;q=0.1',
    fetcher: dependencies.fetcher,
    lookupAll: dependencies.lookupAll,
  });
}

export function htmlLinkResponse(text: string, contentType: string | null | undefined): boolean {
  return (
    /(?:html|xhtml)/iu.test(contentType ?? '') ||
    /^\s*<(?:!doctype\s+html\b|html\b|head\b|body\b)/iu.test(text)
  );
}

export async function parseLinkArticle(
  runtime: Runtime,
  response: Awaited<ReturnType<typeof fetchLinkText>>,
  requestedRuleId: string | undefined,
): Promise<ArticleSource> {
  const contentType = response.response.contentType;
  const url = response.response.url;
  const isXml = !contentType || /(?:xml|rss|atom|text\/plain|octet-stream)/iu.test(contentType);
  if (isXml && /^\s*(?:<\?xml|<rss\b|<feed\b|<rdf:RDF\b)/iu.test(response.text)) {
    const episodes = readPodcastFeed(response.text, url);
    if (episodes) {
      const [episode] = episodes;
      if (!episode) throw new Error('订阅源中没有可导入的音频集。');
      return {
        article: {
          title: episode.title,
          text: '',
          safeHtml: '',
          audioUrls: episodes.map((item) => item.audioUrl),
          parser: 'podcast-feed',
          warnings: [],
          ruleId: null,
        },
        url,
        selectedRule: null,
        episodes,
      };
    }
  }
  const html = htmlLinkResponse(response.text, contentType);
  if (contentType && /^text\/plain(?:;|$)/iu.test(contentType) && !html) {
    return {
      url,
      selectedRule: null,
      article: {
        title: '',
        text: response.text,
        safeHtml: '',
        audioUrls: [],
        parser: 'plain-text',
        warnings: [],
        ruleId: null,
      },
    };
  }
  if (contentType && !html) throw new Error('此链接没有返回网页 HTML、文本或播客订阅。');
  const selectedRule = selectRule(runtime.dir, url, requestedRuleId);
  const article = await parseArticle({
    html: response.text,
    url,
    ...(selectedRule ? { rule: selectedRule.rule } : {}),
  });
  return { article, url, selectedRule };
}
function selectRule(
  dataDir: string,
  urlInput: string,
  requestedRuleId?: string,
): SelectedRule | null {
  const url = new URL(urlInput);
  const rules = readParserRules(dataDir);
  if (requestedRuleId) {
    const selected = rules.find((info) => info.rule.id === requestedRuleId);
    if (!selected) throw new Error(`正文解析规则不存在：${requestedRuleId}`);
    if (!selected.enabled)
      throw new Error(`正文解析规则 ${requestedRuleId} 已停用，请先启用后再选择。`);
    if (selected.rule.hosts.length && !parserRuleMatchesHost(selected.rule, url.hostname))
      throw new Error(`正文解析规则 ${requestedRuleId} 不适用于此网站。`);
    return { rule: selected.rule };
  }
  const matches = rules
    .filter((info) => info.enabled && parserRuleMatchesHost(info.rule, url.hostname))
    .map((info) => ({ ...info, score: ruleHostScore(info.rule, url.hostname) }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        (left.origin === right.origin ? 0 : left.origin === 'custom' ? -1 : 1),
    );
  const match = matches[0];
  return match ? { rule: match.rule } : null;
}

export function matchingConfiguredSource(runtime: Runtime, inputUrl: string): string | null {
  const url = new URL(inputUrl);
  for (const adapter of configuredSourceRegistry(runtime.dir).values()) {
    const profile = (
      adapter as SourceAdapter & {
        profile?: {
          allowedHosts: string[];
          itemPathPattern: string;
          excludeItemPathPattern?: string;
        };
      }
    ).profile;
    if (!profile || !hostMatches(url.hostname, profile.allowedHosts)) continue;
    if (!new RegExp(profile.itemPathPattern, 'iu').test(url.pathname)) continue;
    if (
      profile.excludeItemPathPattern &&
      new RegExp(profile.excludeItemPathPattern, 'iu').test(url.pathname)
    )
      continue;
    return adapter.id;
  }
  return null;
}

export async function fetchAudio(
  inputUrl: string,
  signal: AbortSignal,
  dependencies: Pick<UrlImportDependencies, 'fetcher' | 'lookupAll'>,
): Promise<AudioSource> {
  const url = normalizeUrl(inputUrl);
  const response = await safeFetch(url, {
    allowedHosts: allowedHostsForUrl(url),
    maxBytes: externalAudioLimits.maxFileSizeBytes,
    timeoutMs: 120_000,
    signal,
    accept: 'audio/*,video/mp4,video/webm,application/octet-stream;q=0.8,*/*;q=0.1',
    fetcher: dependencies.fetcher,
    lookupAll: dependencies.lookupAll,
  });
  const filename = filenameForAudio(response.url, response.contentType);
  if (!filename) throw new Error('链接没有返回受支持的音频格式。');
  if (
    response.contentType &&
    !/^(?:audio\/|video\/(?:mp4|webm)|application\/octet-stream)/iu.test(response.contentType)
  )
    throw new Error('音频链接返回了不受支持的媒体类型。');
  return { bytes: response.bytes, filename, url: response.url };
}

export async function fetchTranscript(
  runtime: Runtime,
  inputUrl: string,
  parser: TextParserPort,
  ruleId: string | undefined,
  signal: AbortSignal,
  dependencies: Pick<UrlImportDependencies, 'fetcher' | 'lookupAll'>,
): Promise<TranscriptSource> {
  const url = normalizeUrl(inputUrl);
  const response = await safeFetch(url, {
    allowedHosts: allowedHostsForUrl(url),
    maxBytes: MAX_DOCUMENT_BYTES,
    timeoutMs: 60_000,
    signal,
    accept: 'text/*,application/pdf,application/epub+zip,application/octet-stream;q=0.5,*/*;q=0.1',
    fetcher: dependencies.fetcher,
    lookupAll: dependencies.lookupAll,
  });
  const filename = filenameFromUrl(response.url) || 'transcript.txt';
  const contentType = response.contentType?.split(';', 1)[0]?.trim() ?? null;
  const format = formatFromUrl(response.url, contentType);
  if (format === 'html') {
    const selectedRule = selectRule(runtime.dir, response.url, ruleId);
    const article = await parseArticle({
      html: new TextDecoder('utf-8', { fatal: false }).decode(response.bytes),
      url: response.url,
      ...(selectedRule ? { rule: selectedRule.rule } : {}),
    });
    const result = await parsePlainText(
      parser,
      article.text,
      response.url,
      article.title,
      article.parser,
    );
    return { ...result, bytes: new TextEncoder().encode(article.text), format, url: response.url };
  }
  const result = await parser.parse({
    format: format as TextParseInput['format'],
    content: response.bytes,
    filename,
    mimeType: contentType,
    sourceUrl: response.url,
  });
  return {
    document: result,
    url: response.url,
    format,
    bytes: response.bytes,
    parser: `text-parser:${format}`,
  };
}

export async function parsePlainText(
  parser: TextParserPort,
  text: string,
  sourceUrl: string,
  title: string,
  parserName: string,
): Promise<TranscriptSource> {
  const bytes = new TextEncoder().encode(text);
  const document = await parser.parse({
    format: 'text',
    mimeType: 'text/plain',
    filename: filenameFromUrl(sourceUrl) || `${title}.txt`,
    sourceUrl,
    content: text,
  });
  return { document, url: sourceUrl, format: 'text', bytes, parser: parserName };
}

export async function parseTranscriptBytes(
  parser: TextParserPort,
  bytes: Uint8Array,
  sourceUrl: string,
  format: 'vtt' | 'srt',
  filename: string,
  parserName: string,
): Promise<TranscriptSource> {
  const document = await parser.parse({
    format,
    filename,
    mimeType: format === 'vtt' ? 'text/vtt' : 'application/x-subrip',
    sourceUrl,
    content: bytes,
  });
  return { document, url: sourceUrl, format, bytes, parser: parserName };
}
