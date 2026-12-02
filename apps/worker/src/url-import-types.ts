import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { z } from 'zod';
import type { ParserRule, UrlImportInput } from '@listening/contracts';
import {
  importContentTypeSchema,
  importLanguageSchema,
  importLanguageTagSchema,
  importParsingOptionsSchema,
  importParsingDefaults,
  importRuleIdSchema,
  translationImportOptionsSchema,
  type VideoImportResult,
} from '@listening/runtime';
import {
  importKindForChannel,
  importLinkChannel,
  normalizeImportLink,
  importVideoAudio,
  probeVideoCaptions,
  resolveExternalAudio,
  resolveImportRule,
  type Runtime,
} from '@listening/runtime';
import type { ParsedDocument } from '@listening/materials';
import type {
  ArticleParseResult,
  PodcastEpisode,
  SafeFetchOptions,
  SourceDetail,
} from '@listening/sources';
import { hostMatches } from '@listening/sources';
import { importSource } from './source-jobs.js';

export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
export const MAX_PREVIEW_CHARACTERS = 5000;
export const PAGE_AUDIO_WARNING = '没有从正文规则中确认主音频，请单独附加音频。';
const AUDIO_EXTENSIONS = new Set([
  'mp3',
  'm4a',
  'wav',
  'ogg',
  'webm',
  'mp4',
  'aac',
  'flac',
  'opus',
  'm4v',
  'mov',
]);

export const INPUT_SCHEMA = z
  .object({
    url: z.string().url().max(8000),
    kind: z.enum(['auto', 'web', 'audio', 'video']).default('auto'),
    title: z.string().trim().min(1).max(300).optional(),
    ruleId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,79}$/u)
      .optional(),
    audioUrl: z.string().url().max(8000).optional(),
    transcriptUrl: z.string().url().max(8000).optional(),
    language: z.union([importLanguageTagSchema, importLanguageSchema]).optional(),
    importRuleId: importRuleIdSchema.optional(),
    contentType: importContentTypeSchema.optional(),
    parsingOptions: importParsingOptionsSchema.optional(),
    collectionId: z.string().min(1).max(160).nullable().optional(),
    translation: translationImportOptionsSchema.optional(),
  })
  .strict();

export interface UrlImportDependencies {
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  lookupAll?: SafeFetchOptions['lookupAll'];
  videoImporter?: typeof importVideoAudio;
  configuredSourceImporter?: typeof importSource;
  configuredSourceInspector?: (
    sourceId: string,
    sourceItemId: string,
    signal?: AbortSignal,
  ) => Promise<Pick<SourceDetail, 'audioUrl' | 'audioKind'>>;
  videoMetadataProbe?: typeof probeVideoCaptions;
  externalAudioResolver?: typeof resolveExternalAudio;
}

type UrlImportParameters = z.infer<typeof INPUT_SCHEMA>;
export type ParsedUrlImport = ReturnType<typeof applyUrlImportRule>['input'];

export interface SelectedRule {
  rule: ParserRule;
}

export interface ArticleSource {
  article: Omit<ArticleParseResult, 'parser'> & {
    parser: ArticleParseResult['parser'] | 'podcast-feed' | 'plain-text';
  };
  url: string;
  selectedRule: SelectedRule | null;
  episodes?: PodcastEpisode[];
}

export interface TranscriptSource {
  document: ParsedDocument;
  url: string | null;
  format: string;
  bytes: Uint8Array;
  parser: string;
}

export interface AudioSource {
  bytes: Uint8Array;
  filename: string;
  url: string;
  durationMs?: number;
  video?: VideoImportResult;
}

export function applyUrlImportRule(runtime: Runtime, input: UrlImportParameters) {
  const url = normalizeImportLink(input.url);
  const channel = importLinkChannel(url);
  const rule = resolveImportRule(runtime, {
    channel,
    url,
    importRuleId: input.importRuleId,
  });
  const options = rule?.options;
  const contentType = input.contentType ?? options?.contentType;
  const languageOptions = {
    ...options?.language,
    ...(typeof input.language === 'string' ? { sourceLanguage: input.language } : input.language),
  };
  const kind = importKindForChannel(
    channel,
    {
      kind: input.kind === 'auto' && !input.contentType ? options?.kind : input.kind,
      contentType,
    },
    url,
  );
  return {
    url,
    channel,
    ruleId: rule?.id ?? null,
    kind,
    rule,
    input: {
      ...input,
      url,
      contentType,
      language: languageOptions.sourceLanguage ?? 'en',
      languageOptions,
      parsingOptions: {
        ...importParsingDefaults(contentType),
        ...options?.parsingOptions,
        ...input.parsingOptions,
      },
    },
  };
}
export function allowedHostsForUrl(value: string): string[] {
  const hostname = new URL(value).hostname;
  return [hostname, `*.${hostname}`];
}

export function normalizeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('请输入有效的 HTTPS 链接。', { cause: error });
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443'))
    throw new Error('链接必须使用不带账号密码的默认端口HTTPS。');
  url.hash = '';
  return url.toString();
}

export function filenameForAudio(urlInput: string, mimeType: string | null): string | null {
  const fromUrl = extname(new URL(urlInput).pathname).toLowerCase();
  const extension = AUDIO_EXTENSIONS.has(fromUrl.slice(1)) ? fromUrl : mimeExtension(mimeType);
  return extension ? `source${extension}` : null;
}

function mimeExtension(mimeType: string | null): string | null {
  const mime = mimeType?.split(';', 1)[0]?.trim().toLowerCase();
  return (
    (
      {
        'audio/mpeg': '.mp3',
        'audio/mp3': '.mp3',
        'audio/mp4': '.m4a',
        'video/mp4': '.mp4',
        'audio/wav': '.wav',
        'audio/x-wav': '.wav',
        'audio/ogg': '.ogg',
        'audio/webm': '.webm',
        'video/webm': '.webm',
        'audio/aac': '.aac',
        'audio/flac': '.flac',
        'audio/opus': '.opus',
        'video/quicktime': '.mov',
      } as Record<string, string>
    )[mime ?? ''] ?? null
  );
}

export function formatFromUrl(urlInput: string, mimeType: string | null): string {
  const extension = extname(new URL(urlInput).pathname).toLowerCase().slice(1);
  if (extension === 'ssa') return 'ass';
  if (['txt', 'md'].includes(extension)) return 'text';
  if (['text', 'srt', 'vtt', 'ass', 'html', 'pdf', 'epub'].includes(extension)) return extension;
  if (mimeType === 'text/vtt') return 'vtt';
  if (mimeType === 'application/x-subrip' || mimeType === 'application/srt') return 'srt';
  if (mimeType === 'text/html' || mimeType === 'application/xhtml+xml') return 'html';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === 'application/epub+zip') return 'epub';
  return 'text';
}

export function filenameFromUrl(urlInput: string): string {
  const raw = new URL(urlInput).pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(raw).replace(/[\\/\0\r\n]/gu, '_');
  } catch {
    return raw.replace(/[\\/\0\r\n]/gu, '_');
  }
}

export function titleFromUrl(urlInput: string): string {
  const url = new URL(urlInput);
  const host = url.hostname.toLowerCase().replace(/^www\./u, '');
  if (hostMatches(host, ['youtube.com', 'youtube-nocookie.com', 'youtu.be'])) {
    const id = url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).at(-1);
    return `YouTube ${id || 'video'}`.slice(0, 300);
  }
  if (hostMatches(host, ['bilibili.com', 'bilibili.tv', 'b23.tv'])) {
    const id = url.pathname
      .split('/')
      .filter(Boolean)
      .find((part) => /^(?:BV[\w]+|av\d+)$/iu.test(part));
    return `Bilibili ${id || 'video'}`.slice(0, 300);
  }
  const filename = filenameFromUrl(urlInput)
    .replace(/\.[^.]+$/u, '')
    .replace(/[-_]+/gu, ' ')
    .trim();
  return (filename || host.replace(/\.[a-z]{2,}$/iu, '').replace(/[.-]+/gu, ' ')).slice(0, 300);
}

export function usefulSourceTitle(candidate: unknown, urlInput: string): string | null {
  if (typeof candidate !== 'string') return null;
  const title = candidate.replace(/\s+/gu, ' ').trim().slice(0, 300);
  if (!title || /^(?:home(?:page)?|index|untitled|imported (?:article|video))$/iu.test(title))
    return null;

  let host = '';
  try {
    host = new URL(urlInput).hostname.toLowerCase().replace(/^www\./u, '');
  } catch {
    return title;
  }
  const normalized = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const hostname = host.replace(/[^\p{L}\p{N}]+/gu, '');
  const hostWithoutLastLabel = host.split('.').slice(0, -1).join('.');
  const shortHostname = hostWithoutLastLabel.replace(/[^\p{L}\p{N}]+/gu, '');
  if (normalized === hostname || (shortHostname && normalized === shortHostname)) return null;
  return title;
}

export function ruleHostScore(rule: ParserRule, hostname: string): number {
  return rule.hosts.reduce((score, pattern) => {
    const wildcard = pattern.startsWith('*.');
    const host = wildcard ? pattern.slice(2) : pattern;
    return hostname === host ? Math.max(score, 10_000 + host.length) : Math.max(score, host.length);
  }, 0);
}

export function urlImportSourceItemId(input: Record<string, unknown>): string {
  return 'url-v1-' + sha256(JSON.stringify(input));
}

export function sha256(value: Uint8Array | string): string {
  return createHash('sha256').update(value).digest('hex');
}
