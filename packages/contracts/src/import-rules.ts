import type { ImportCapabilityId } from './components.js';

export const IMPORT_CHANNEL_IDS = [
  'bilibili',
  'youtube',
  'podcast',
  'direct-media',
  'transcript',
  'local',
  'cambridge',
  'toefl',
  'unknown',
] as const;
export type ImportChannelId = (typeof IMPORT_CHANNEL_IDS)[number];
export type ImportLinkKind = 'auto' | 'web' | 'audio' | 'video';
export const bilibiliVideoId = /^(?:BV[a-z0-9]{10}|av\d+)$/iu;

export function videoImportChannel(value: string): 'bilibili' | 'youtube' | null {
  if (bilibiliVideoId.test(value)) return 'bilibili';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  const path = url.pathname;
  const belongsTo = (domain: string) => host === domain || host.endsWith('.' + domain);
  if (
    (host === 'b23.tv' && /^\/[a-z0-9]+\/?$/iu.test(path)) ||
    (belongsTo('bilibili.com') && /^\/video\/(?:bv[a-z0-9]+|av\d+)(?:\/|$)/iu.test(path)) ||
    (belongsTo('bilibili.tv') && /\/video\/\d+(?:\/|$)/u.test(path))
  )
    return 'bilibili';
  if (
    (host === 'youtu.be' && /^\/[\w-]+\/?$/u.test(path)) ||
    ((belongsTo('youtube.com') || belongsTo('youtube-nocookie.com')) &&
      ((path === '/watch' && /^[\w-]+$/u.test(url.searchParams.get('v') ?? '')) ||
        /^\/(?:shorts|live|embed|v)\/[\w-]+\/?$/u.test(path)))
  )
    return 'youtube';
  return null;
}

export const IMPORT_CONTENT_TYPES = [
  'auto',
  'video',
  'audio',
  'transcript',
  'document',
  'structured',
  'bilingual_video',
  'podcast_episode',
  'audiobook_chapter',
  'dialogue',
] as const;
export const IMPORT_BILINGUAL_HANDLINGS = ['auto', 'separate', 'preserve', 'source-only'] as const;
export interface ImportLanguageOptions {
  sourceLanguage?: string;
  translationLanguage?: string;
  bilingualHandling?: (typeof IMPORT_BILINGUAL_HANDLINGS)[number];
}
export interface ImportParsingOptions {
  preferSubtitles?: boolean;
  enableOcr?: boolean;
  documentParseMode?: 'auto' | 'ocr' | 'vlm';
  splitSentences?: boolean;
  preserveSpeakers?: boolean;
  preserveTimestamps?: boolean;
}
export interface ImportRuleOptions {
  kind?: ImportLinkKind;
  contentType?: (typeof IMPORT_CONTENT_TYPES)[number];
  language?: ImportLanguageOptions;
  parsingOptions?: ImportParsingOptions;
}
export interface ImportRuleInput {
  name: string;
  description?: string;
  match: {
    channel: ImportChannelId;
    hosts?: string[];
    extensions?: string[];
  };
  options: ImportRuleOptions;
  enabled?: boolean;
}
export interface ImportRule extends ImportRuleInput {
  id: string;
  origin: 'builtin' | 'custom';
  version: number;
  enabled: boolean;
}
export interface ImportChannel {
  id: Exclude<ImportChannelId, 'unknown'>;
  title: string;
  description: string;
  kind: ImportLinkKind;
  capabilityIds: ImportCapabilityId[];
}
export interface ImportLinkDetection {
  url: string;
  channel: ImportChannelId;
  kind: ImportLinkKind;
  ruleId: string | null;
}
