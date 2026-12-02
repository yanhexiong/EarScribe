import { load, type CheerioAPI } from 'cheerio';
type HtmlNodes = ReturnType<CheerioAPI>;
import { SafeFetchError, type SourceAudioKind, type SourceDocumentFormat } from './types.js';
import {
  WebSourceProfileSchema,
  type ResourceRule,
  type TextRule,
  type WebSourceProfile,
} from './web-rules.js';

export interface ParsedWebLesson {
  title: string;
  summary: string | null;
  difficulty: string | null;
  metadata: Record<string, string>;
  audio: {
    url: string;
    kind: SourceAudioKind;
    ruleIndex: number;
    selector: string;
    allowedHosts: string[];
  };
  transcript: {
    url: string;
    format: SourceDocumentFormat;
    contentSelector?: string;
    contentExcludeSelectors?: string[];
    allowedHosts: string[];
  };
  evidence: {
    profileId: string;
    profileRevision: number;
    sourceUrl: string;
    transcriptSelector?: string;
    audioSelector: string;
  };
}
export interface ParsedWebCandidate {
  url: string;
  title: string;
  summary: string | null;
}
export interface WebPageParserPort {
  parseLesson(input: { html: string; url: string; profile: WebSourceProfile }): ParsedWebLesson;
  parseListing(input: { html: string; url: string; profile: WebSourceProfile }): {
    items: ParsedWebCandidate[];
    hasNext: boolean;
  };
}

const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim();
export function hostMatches(host: string, allowedHosts: readonly string[]): boolean {
  const normalized = host.toLowerCase();
  return allowedHosts.some((entry) => {
    const wildcard = entry.startsWith('*.');
    const allowed = (wildcard ? entry.slice(2) : entry).toLowerCase();
    return normalized === allowed || (wildcard && normalized.endsWith('.' + allowed));
  });
}
export function ruleUrl(
  value: string,
  base: string,
  allowedHosts: readonly string[],
  pattern?: string,
): string | null {
  try {
    const url = new URL(value, base);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443') ||
      !hostMatches(url.hostname, allowedHosts)
    )
      return null;
    if (pattern && !new RegExp(pattern, 'iu').test(url.pathname)) return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}
function select(context: HtmlNodes, selector?: string): HtmlNodes {
  if (!selector) return context.first();
  return context.is(selector) ? context.filter(selector) : context.find(selector);
}
function transformText(value: string, rule: TextRule): string {
  for (const replacement of rule.replace)
    value = value.replace(new RegExp(replacement.pattern, 'giu'), replacement.replacement);
  if (rule.match) value = value.match(new RegExp(rule.match, 'iu'))?.[rule.capture] ?? '';
  if (rule.transform === 'uppercase') value = value.toUpperCase();
  if (rule.transform === 'lowercase') value = value.toLowerCase();
  return normalize(value);
}
function textFromRules(context: HtmlNodes, rules: TextRule[], link?: HtmlNodes, url = ''): string {
  for (const rule of rules) {
    if (rule.scope === 'url') {
      const value = transformText(url, rule);
      if (value) return value;
      continue;
    }
    const scope = rule.scope === 'link' && link ? link : context;
    const selected = select(scope, rule.selector);
    for (let index = 0; index < selected.length; index++) {
      const element = selected.eq(index).clone();
      for (const selector of rule.remove) element.find(selector).remove();
      if (rule.before) {
        const boundary = element.find(rule.before).first();
        const contents = boundary.parent().contents();
        const position = contents.toArray().indexOf(boundary.get(0)!);
        if (position >= 0) contents.slice(position).remove();
      }
      element.find('br').replaceWith(' ');
      const value = transformText(
        normalize(rule.attribute ? (element.attr(rule.attribute) ?? '') : element.text()),
        rule,
      );
      if (value) return value;
    }
  }
  return '';
}
function resourceFromRules(
  $: CheerioAPI,
  url: string,
  profile: WebSourceProfile,
  rules: ResourceRule[],
) {
  for (const [ruleIndex, rule] of rules.entries()) {
    for (const node of $(rule.selector).toArray()) {
      const element = $(node);
      if (
        rule.excludeAncestors.some(
          (selector) => element.is(selector) || element.closest(selector).length > 0,
        )
      )
        continue;
      if (rule.labelPattern && !new RegExp(rule.labelPattern, 'iu').test(normalize(element.text())))
        continue;
      let raw = element.attr(rule.attribute);
      if (!raw) continue;
      if (rule.queryParameter) {
        try {
          raw = new URL(raw, url).searchParams.get(rule.queryParameter) ?? undefined;
        } catch {
          continue;
        }
      }
      if (!raw) continue;
      const allowedHosts = rule.allowedHosts ?? profile.allowedHosts;
      const resolved = ruleUrl(raw, url, allowedHosts, rule.pathPattern);
      if (
        !resolved ||
        (rule.excludePathPattern &&
          new RegExp(rule.excludePathPattern, 'iu').test(new URL(resolved).pathname))
      )
        continue;
      return { url: resolved, kind: rule.kind, ruleIndex, selector: rule.selector, allowedHosts };
    }
  }
  return null;
}

/** Cheerio supplies HTML parsing and CSS selection; profiles supply all website structure. */
export class CheerioWebPageParser implements WebPageParserPort {
  parseLesson(input: { html: string; url: string; profile: WebSourceProfile }): ParsedWebLesson {
    const profile = WebSourceProfileSchema.parse(input.profile);
    if (!ruleUrl(input.url, profile.baseUrl, profile.allowedHosts, profile.itemPathPattern))
      throw new SafeFetchError('disallowed_host', '页面不属于所选来源规则');
    const $ = load(input.html);
    const title =
      textFromRules($.root(), profile.lesson.title, undefined, input.url) ||
      new URL(input.url).pathname.split('/').at(-1)!;
    const audio = resourceFromRules($, input.url, profile, profile.lesson.audio);
    if (!audio)
      throw new SafeFetchError(
        'http_status',
        profile.title +
          '：未找到规则允许的主音频；词汇讲解和相关课程音频不会代替主录音。请检查来源规则或手动导入音频。',
      );
    const rule = profile.lesson.transcript;
    let transcript: ParsedWebLesson['transcript'];
    if (rule.kind === 'inline') {
      const selector = rule.selectors.find((selector) => {
        const roots = $(selector).clone();
        roots.find('script,style,noscript').remove();
        for (const exclusion of rule.excludeSelectors) roots.find(exclusion).remove();
        return normalize(roots.text()).length >= rule.minCharacters;
      });
      if (!selector)
        throw new SafeFetchError(
          'http_status',
          profile.title +
            '：页面没有匹配到有效原文区域，请更新解析规则或手动导入原文。规则版本：' +
            profile.revision,
        );
      transcript = {
        url: input.url,
        format: 'html',
        contentSelector: selector,
        contentExcludeSelectors: rule.excludeSelectors,
        allowedHosts: profile.allowedHosts,
      };
    } else {
      const resource = resourceFromRules($, input.url, profile, rule.links);
      if (!resource)
        throw new SafeFetchError(
          'http_status',
          profile.title + '：未找到配套原文下载链接，请检查来源规则。',
        );
      transcript = { url: resource.url, format: rule.format, allowedHosts: resource.allowedHosts };
    }
    return {
      title,
      summary: textFromRules($.root(), profile.lesson.summary, undefined, input.url) || null,
      difficulty: textFromRules($.root(), profile.lesson.difficulty, undefined, input.url) || null,
      metadata: Object.fromEntries(
        Object.entries(profile.lesson.metadata)
          .map(([key, rules]) => [key, textFromRules($.root(), rules, undefined, input.url)])
          .filter(([, value]) => value),
      ),
      audio,
      transcript,
      evidence: {
        profileId: profile.id,
        profileRevision: profile.revision,
        sourceUrl: input.url,
        transcriptSelector: transcript.contentSelector,
        audioSelector: audio.selector,
      },
    };
  }
  parseListing(input: { html: string; url: string; profile: WebSourceProfile }) {
    const profile = WebSourceProfileSchema.parse(input.profile);
    if (!ruleUrl(input.url, profile.baseUrl, profile.allowedHosts))
      throw new SafeFetchError('disallowed_host', '目录不属于所选来源规则');
    const $ = load(input.html);
    const items: ParsedWebCandidate[] = [];
    const seen = new Set<string>();
    for (const node of $(profile.listing.linkSelector).toArray()) {
      const link = $(node);
      const href = link.attr('href');
      if (!href) continue;
      const url = ruleUrl(href, input.url, profile.allowedHosts, profile.itemPathPattern);
      if (
        !url ||
        seen.has(url) ||
        (profile.excludeItemPathPattern &&
          new RegExp(profile.excludeItemPathPattern, 'iu').test(new URL(url).pathname))
      )
        continue;
      const closest = link.closest(profile.listing.containerSelector);
      const container = closest.length ? closest : link;
      const title = textFromRules(container, profile.listing.title, link);
      if (!title) continue;
      const rawSummary = textFromRules(container, profile.listing.summary, link);
      const summary =
        (rawSummary.startsWith(title) ? rawSummary.slice(title.length).trim() : rawSummary).slice(
          0,
          280,
        ) || null;
      seen.add(url);
      items.push({ url, title, summary });
    }
    return {
      items,
      hasNext: !!profile.listing.nextSelector && $(profile.listing.nextSelector).length > 0,
    };
  }
}
export const createWebPageParser = (): WebPageParserPort => new CheerioWebPageParser();
