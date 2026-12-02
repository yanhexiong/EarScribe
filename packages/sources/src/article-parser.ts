import type { JSDOM } from 'jsdom';
import { load } from 'cheerio';

export interface ArticleParserRule {
  id: string;
  titleSelector?: string;
  contentSelector: string;
  excludeSelectors: string[];
  audioSelector?: string;
  audioAttribute?: 'src' | 'href';
}

export interface ArticleParseInput {
  html: string;
  url: string;
  rule?: ArticleParserRule;
}

export interface ArticleParseResult {
  title: string;
  text: string;
  safeHtml: string;
  audioUrls: string[];
  parser: 'readability' | 'selector-rule';
  ruleId: string | null;
  warnings: string[];
}

const EXCLUDED_AUDIO_PATH =
  /(?:^|[\/_-])(?:vocab(?:ulary)?|example|quiz|question|pronunciation|sample)(?:[\/_-]|\.)/iu;
const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.m4a',
  '.wav',
  '.ogg',
  '.opus',
  '.aac',
  '.webm',
  '.mp4',
]);
const BLOCK_TAGS = new Set([
  'address',
  'article',
  'blockquote',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'ul',
]);
const STRIPPED_TAGS =
  'script,style,noscript,template,iframe,object,embed,form,button,input,textarea,select,option,svg,canvas,video,audio,source,link,meta,base';

export async function parseArticle(input: ArticleParseInput): Promise<ArticleParseResult> {
  // jsdom adds ~90 MiB to any process that imports it, so load it only when an article is parsed.
  const [{ JSDOM: Dom }, { Readability }] = await Promise.all([
    import('jsdom'),
    import('@mozilla/readability'),
  ]);
  const warnings: string[] = [];
  const baseUrl = safeBaseUrl(input.url);
  const $ = load(input.html, { baseURI: baseUrl });
  let title = normalize($('title').first().text()) || titleFromUrl(baseUrl);
  let contentHtml = '';
  let parser: ArticleParseResult['parser'] = 'readability';
  let ruleId: string | null = null;
  let audioUrls: string[] = [];

  if (input.rule) {
    try {
      const nodes = $(input.rule.contentSelector);
      if (nodes.length > 0) {
        const selected = nodes.clone();
        for (const selector of input.rule.excludeSelectors) selected.find(selector).remove();
        selected.find(STRIPPED_TAGS).remove();
        contentHtml = selected
          .toArray()
          .map((node) => $.html(node))
          .join('\n');
        if (input.rule.titleSelector) {
          const selectedTitle = normalize($(input.rule.titleSelector).first().text());
          if (selectedTitle) title = selectedTitle;
        }
        audioUrls = collectRuleAudio($, input.rule, baseUrl);
        parser = 'selector-rule';
        ruleId = input.rule.id;
      } else {
        warnings.push(`规则 ${input.rule.id} 未找到正文选择器，已回退到 Mozilla Readability。`);
      }
    } catch (error) {
      warnings.push(
        `规则 ${input.rule.id} 的 CSS 选择器无效，已回退到 Mozilla Readability：${
          error instanceof Error ? error.message : '解析失败'
        }`,
      );
    }
  }

  if (!contentHtml) {
    const dom = new Dom(input.html, { url: baseUrl });
    try {
      const article = new Readability(dom.window.document).parse();
      if (article?.content) {
        contentHtml = article.content;
        title = normalize(article.title ?? '') || title;
      }
    } finally {
      dom.window.close();
    }
  }

  if (parser === 'readability') audioUrls = collectGenericAudio($, baseUrl);

  const safeHtml = sanitizeHtml(Dom, contentHtml, baseUrl);
  const text = htmlToText(Dom, safeHtml, baseUrl);
  if (!text) warnings.push('页面正文没有提取到可读文字。');
  if (audioUrls.length === 0) warnings.push('没有从正文规则中确认主音频，请单独附加音频。');
  return { title, text, safeHtml, audioUrls, parser, ruleId, warnings };
}

function collectRuleAudio(
  $: ReturnType<typeof load>,
  rule: ArticleParserRule,
  baseUrl: string,
): string[] {
  if (!rule.audioSelector) return [];
  return collectAudioElements(
    $,
    rule.audioSelector,
    baseUrl,
    rule.audioAttribute ?? 'src',
    rule.excludeSelectors.join(','),
    false,
  );
}

function collectGenericAudio($: ReturnType<typeof load>, baseUrl: string): string[] {
  const playerSelector = 'audio[src],audio source[src],video[src],video source[src]';
  const excluded =
    'nav,footer,aside,[role="navigation"],.vocab,.vocabulary,.vocab-challenge,.quiz,.example,.relatedvideo,.related,.recommend';
  const preferred = collectAudioElements(
    $,
    `main ${playerSelector},article ${playerSelector}`,
    baseUrl,
    'src',
    excluded,
    true,
  );
  if (preferred.length) return preferred;
  const page = collectAudioElements($, playerSelector, baseUrl, 'src', excluded, true);
  return page.length === 1 ? page : [];
}

function collectAudioElements(
  $: ReturnType<typeof load>,
  selector: string,
  baseUrl: string,
  attribute: 'src' | 'href',
  excludeSelector: string,
  mediaElementOnly: boolean,
): string[] {
  const urls = new Set<string>();
  for (const element of $(selector).toArray()) {
    const candidate = $(element);
    if (excludeSelector && candidate.closest(excludeSelector).length > 0) continue;
    const raw = candidate.attr(attribute);
    if (!raw) continue;
    let url: URL;
    try {
      url = new URL(raw, baseUrl);
    } catch {
      continue;
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443') ||
      EXCLUDED_AUDIO_PATH.test(url.pathname)
    )
      continue;
    const extension = url.pathname.match(/\.[^.\/]+$/u)?.[0]?.toLowerCase();
    const tagName = element.type === 'tag' ? element.tagName.toLowerCase() : '';
    const mediaElement = ['audio', 'source', 'video'].includes(tagName);
    if (mediaElementOnly ? !mediaElement : !mediaElement && !AUDIO_EXTENSIONS.has(extension ?? ''))
      continue;
    url.hash = '';
    urls.add(url.toString());
  }
  return [...urls];
}

function sanitizeHtml(Dom: typeof JSDOM, html: string, url: string): string {
  if (!html) return '';
  const dom = new Dom(`<!doctype html><body>${html}</body>`, { url });
  try {
    const body = dom.window.document.body;
    body.querySelectorAll(STRIPPED_TAGS).forEach((node) => node.remove());
    body.querySelectorAll('*').forEach((node) => {
      for (const attribute of [...node.attributes]) node.removeAttribute(attribute.name);
    });
    return body.innerHTML;
  } finally {
    dom.window.close();
  }
}

function htmlToText(Dom: typeof JSDOM, html: string, url: string): string {
  const dom = new Dom(`<!doctype html><body>${html}</body>`, { url });
  try {
    let output = '';
    const visit = (node: Node): void => {
      if (node.nodeType === node.TEXT_NODE) {
        output += node.textContent ?? '';
        return;
      }
      if (node.nodeType !== node.ELEMENT_NODE) {
        node.childNodes.forEach(visit);
        return;
      }
      const element = node as Element;
      const tag = element.tagName.toLowerCase();
      if (tag === 'br') {
        output += '\n';
        return;
      }
      if (BLOCK_TAGS.has(tag) && output.trim()) output += '\n\n';
      element.childNodes.forEach(visit);
      if (BLOCK_TAGS.has(tag)) output += '\n\n';
    };
    dom.window.document.body.childNodes.forEach(visit);
    return output
      .replace(/[\t\f\v ]+/gu, ' ')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/\n{3,}/gu, '\n\n')
      .trim();
  } finally {
    dom.window.close();
  }
}

function normalize(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function safeBaseUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.toString();
  } catch {}
  return 'https://invalid.local/';
}

function titleFromUrl(url: string): string {
  const path = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  return (
    decodeURIComponent(path.replace(/\.[^.]+$/u, '').replace(/[-_]+/gu, ' ')) || 'Imported article'
  );
}
