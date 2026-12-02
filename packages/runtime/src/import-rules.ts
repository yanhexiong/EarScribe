import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import {
  IMPORT_BILINGUAL_HANDLINGS,
  IMPORT_CHANNEL_IDS,
  IMPORT_CONTENT_TYPES,
  bilibiliVideoId,
  examPackChannel,
  videoImportChannel,
  type ImportChannel,
  type ImportChannelId,
  type ImportLinkDetection,
  type ImportLinkKind,
  type ImportRuleOptions,
  type ImportRule,
  type ImportRuleInput,
} from '@listening/contracts';
import { DomainError } from '@listening/domain';
import { z } from 'zod';
import type { Runtime } from './runtime.js';

export const importRuleIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/u);
export const importLinkKindSchema = z.enum(['auto', 'web', 'audio', 'video']);
export const importLanguageTagSchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,19}$/u);
export const importLanguageSchema = z
  .object({
    sourceLanguage: importLanguageTagSchema.optional(),
    translationLanguage: importLanguageTagSchema.optional(),
    bilingualHandling: z.enum(IMPORT_BILINGUAL_HANDLINGS).optional(),
  })
  .strict();
export const importParsingOptionsSchema = z
  .object({
    preferSubtitles: z.boolean().optional(),
    enableOcr: z.boolean().optional(),
    documentParseMode: z.enum(['auto', 'ocr', 'vlm']).optional(),
    splitSentences: z.boolean().optional(),
    preserveSpeakers: z.boolean().optional(),
    preserveTimestamps: z.boolean().optional(),
  })
  .strict();
export const importContentTypeSchema = z.enum(IMPORT_CONTENT_TYPES);
export const importRuleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(600).optional(),
    match: z
      .object({
        channel: z.enum(IMPORT_CHANNEL_IDS),
        hosts: z
          .array(
            z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^(?:\*\.)?(?:[a-z0-9-]+\.)+[a-z0-9-]+$/u)
              .max(253),
          )
          .max(30)
          .optional(),
        extensions: z
          .array(
            z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^\.?[a-z0-9]{1,12}$/u)
              .transform((ext) => ext.replace(/^\./u, '')),
          )
          .max(30)
          .optional(),
      })
      .strict(),
    options: z
      .object({
        kind: importLinkKindSchema.optional(),
        contentType: importContentTypeSchema.optional(),
        language: importLanguageSchema.optional(),
        parsingOptions: importParsingOptionsSchema.optional(),
      })
      .strict(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const IMPORT_CHANNELS: ImportChannel[] = [
  {
    id: 'bilibili',
    title: '哔哩哔哩',
    description: '导入 BV、AV 视频或 b23.tv 分享链接',
    kind: 'video',
    capabilityIds: ['video-import', 'subtitle-ocr'],
  },
  {
    id: 'youtube',
    title: 'YouTube',
    description: '导入视频、Shorts 或 youtu.be 分享链接',
    kind: 'video',
    capabilityIds: ['video-import', 'subtitle-ocr'],
  },
  {
    id: 'podcast',
    title: '播客 / RSS',
    description: '导入包含音频的播客页面或 RSS 订阅',
    kind: 'web',
    capabilityIds: ['local-media'],
  },
  {
    id: 'direct-media',
    title: '媒体直链',
    description: '导入直链音频或视频的音轨',
    kind: 'audio',
    capabilityIds: ['local-media'],
  },
  {
    id: 'transcript',
    title: '原文链接',
    description: '导入纯文本、字幕或可提取文字的文档',
    kind: 'web',
    capabilityIds: [],
  },
  {
    id: 'local',
    title: '本地媒体、字幕和文档',
    description: '上传本地音视频、字幕或文档',
    kind: 'auto',
    capabilityIds: ['local-media', 'document-extraction'],
  },
  {
    id: 'cambridge',
    title: 'Cambridge',
    description: '导入已配对的 Cambridge 音频和原文',
    kind: 'web',
    capabilityIds: ['document-extraction'],
  },
  {
    id: 'toefl',
    title: 'TOEFL',
    description: '导入已配对的 TOEFL 音频和原文',
    kind: 'web',
    capabilityIds: ['document-extraction'],
  },
];

const channelRules: ImportRule[] = IMPORT_CHANNELS.map((channel) => ({
  id: channel.id,
  name: channel.title,
  description: channel.description,
  origin: 'builtin',
  version: 1,
  enabled: true,
  match: { channel: channel.id },
  options: {
    kind: channel.kind,
    language: { sourceLanguage: 'en' },
    ...(channel.kind === 'video' ? { parsingOptions: { preferSubtitles: true } } : {}),
    ...(channel.id === 'transcript' ? { contentType: 'transcript' as const } : {}),
    ...(channel.id === 'youtube' ? { contentType: 'video' as const } : {}),
    ...(channel.id === 'bilibili'
      ? {
          contentType: 'bilingual_video' as const,
          language: {
            sourceLanguage: 'en',
            translationLanguage: 'zh',
            bilingualHandling: 'separate' as const,
          },
        }
      : {}),
    ...(channel.id === 'podcast' ? { contentType: 'podcast_episode' as const } : {}),
    ...(channel.id === 'direct-media' ? { contentType: 'audio' as const } : {}),
    ...(['cambridge', 'toefl'].includes(channel.id)
      ? {
          contentType: 'structured' as const,
          parsingOptions: { preserveSpeakers: true, preserveTimestamps: true },
        }
      : {}),
  },
}));

const localPresets: ImportRuleInput[] = [
  {
    name: '本地视频画面字幕',
    description: '保留字幕时间轴，允许在视频中识别画面字幕。',
    match: { channel: 'local', extensions: ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'] },
    options: {
      contentType: 'video',
      language: { sourceLanguage: 'en' },
      parsingOptions: { enableOcr: true, preserveTimestamps: true },
    },
  },
  {
    name: '本地音频与原文',
    description: '将音频与独立文稿、字幕或粘贴文字配对。',
    match: { channel: 'local', extensions: ['mp3', 'm4a', 'wav', 'ogg', 'flac', 'opus', 'aac'] },
    options: {
      contentType: 'audio',
      language: { sourceLanguage: 'en' },
      parsingOptions: { preserveSpeakers: true },
    },
  },
  {
    name: '本地双语字幕',
    description: '保留字幕时间轴，将中英文分到原文与译文。',
    match: { channel: 'local', extensions: ['srt', 'vtt', 'ass', 'ssa'] },
    options: {
      contentType: 'transcript',
      language: { sourceLanguage: 'en', translationLanguage: 'zh', bilingualHandling: 'separate' },
      parsingOptions: { preserveTimestamps: true, preserveSpeakers: true },
    },
  },
];
const localPresetIds = ['local-video-ocr', 'local-audio-script', 'local-bilingual'] as const;
const builtinRules: ImportRule[] = [
  ...channelRules,
  ...localPresets.map((rule, index): ImportRule => ({
    ...rule,
    id: localPresetIds[index]!,
    origin: 'builtin',
    version: 1,
    enabled: true,
  })),
];
const collection = 'importRules';
const storedRuleSchema = importRuleInputSchema.extend({
  id: importRuleIdSchema,
  origin: z.enum(['builtin', 'custom']),
  version: z.number().int().positive(),
  enabled: z.boolean(),
});
export const decodeImportRuleRecord = (value: unknown) => storedRuleSchema.parse(value);

export function listImportRules({ store }: Runtime, query = ''): ImportRule[] {
  const records = store.list(collection, decodeImportRuleRecord);
  const builtins = builtinRules.map((rule) => records.find(({ id }) => id === rule.id) ?? rule);
  const search = query.trim().toLowerCase();
  return [...builtins, ...records.filter(({ origin }) => origin === 'custom')].filter((rule) =>
    [
      rule.id,
      rule.name,
      rule.description,
      rule.match.channel,
      ...(rule.match.hosts ?? []),
      ...(rule.match.extensions ?? []),
    ].some((value) => value?.toLowerCase().includes(search)),
  );
}

function requireRule(runtime: Runtime, id: string): ImportRule {
  const rule =
    runtime.store.get(collection, id, decodeImportRuleRecord) ??
    builtinRules.find((rule) => rule.id === id);
  if (!rule) throw new DomainError('not_found', '导入规则不存在。');
  return rule;
}

export function createImportRule(runtime: Runtime, body: ImportRuleInput): ImportRule {
  const input = importRuleInputSchema.parse(body);
  const rule: ImportRule = {
    ...input,
    id: `rule-${randomUUID()}`,
    origin: 'custom',
    version: 1,
    enabled: input.enabled ?? true,
  };
  runtime.store.put(collection, rule.id, rule);
  return rule;
}

export function updateImportRule(
  runtime: Runtime,
  id: string,
  input: ImportRuleInput,
  expectedVersion?: number,
): ImportRule {
  return runtime.store.transaction(() => {
    const rule = requireRule(runtime, id);
    if (rule.origin === 'builtin')
      throw new DomainError('validation_error', '内置导入规则为只读，请复制后编辑。');
    if (expectedVersion !== undefined && expectedVersion !== rule.version)
      throw new DomainError('conflict', '规则已被修改，请刷新后重试。');
    const updated = {
      ...importRuleInputSchema.parse(input),
      id,
      origin: rule.origin,
      version: rule.version + 1,
      enabled: input.enabled ?? rule.enabled,
    };
    runtime.store.put(collection, id, updated);
    return updated;
  });
}

export function enableImportRule(runtime: Runtime, id: string, enabled: boolean): ImportRule {
  return runtime.store.transaction(() => {
    const rule = requireRule(runtime, id);
    if (rule.enabled === enabled) return rule;
    const updated = { ...rule, enabled, version: rule.version + 1 };
    runtime.store.put(collection, id, updated);
    return updated;
  });
}

export function duplicateImportRule(
  runtime: Runtime,
  id: string,
  name?: string,
  description?: string,
): ImportRule {
  const rule = requireRule(runtime, id);
  return createImportRule(runtime, {
    name: name ?? `${rule.name.slice(0, 115)}（副本）`,
    description: description ?? rule.description,
    match: rule.match,
    options: rule.options,
  });
}

export function resetImportRule(runtime: Runtime, id: string): ImportRule {
  return runtime.store.transaction(() => {
    const rule = requireRule(runtime, id);
    const builtin = builtinRules.find((candidate) => candidate.id === id);
    if (!builtin) throw new DomainError('validation_error', '只有内置导入规则支持恢复默认。');
    if (rule === builtin) return builtin;
    const updated = { ...builtin, version: rule.version + 1 };
    runtime.store.put(collection, id, updated);
    return updated;
  });
}

export function deleteImportRule(runtime: Runtime, id: string): void {
  runtime.store.transaction(() => {
    if (requireRule(runtime, id).origin === 'builtin')
      throw new DomainError('validation_error', '内置导入规则不能删除。');
    runtime.store.remove(collection, id);
  });
}

export function normalizeImportLink(value: string): string {
  const input = value.trim();
  const bareVideoId = bilibiliVideoId.test(input);
  const sourceId = /^bv/iu.test(input) ? 'BV' + input.slice(2) : input.toLowerCase();
  const url = z
    .string()
    .url()
    .parse(bareVideoId ? `https://www.bilibili.com/video/${sourceId}` : input);
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port)
    throw new DomainError('validation_error', '请输入不含账号密码的 HTTPS 链接。');
  parsed.hash = '';
  return parsed.href;
}

function domainMatches(host: string, root: string) {
  return host === root || host.endsWith(`.${root}`);
}

const mediaExtensions = new Set([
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
const transcriptExtensions = new Set([
  'txt',
  'text',
  'srt',
  'vtt',
  'ass',
  'ssa',
  'pdf',
  'epub',
  'md',
]);

export function importLinkFileType(value: string): 'audio' | 'transcript' | null {
  const extension = extname(new URL(value).pathname).slice(1).toLowerCase();
  if (mediaExtensions.has(extension)) return 'audio';
  if (transcriptExtensions.has(extension)) return 'transcript';
  return null;
}

export function importLinkChannel(value: string): ImportChannelId {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  const path = url.pathname;
  const platform = videoImportChannel(value);
  if (platform) return platform;
  const examChannel = examPackChannel(value);
  if (examChannel) return examChannel;
  const fileType = importLinkFileType(value);
  if (fileType === 'audio') return 'direct-media';
  if (fileType === 'transcript') return 'transcript';
  const extension = extname(path).slice(1).toLowerCase();
  if (
    ['rss', 'xml', 'atom'].includes(extension) ||
    /\/(?:podcasts?|rss|feeds?|atom)(?:\/|$)/iu.test(path) ||
    [
      'podcasts.apple.com',
      'open.spotify.com',
      'feeds.buzzsprout.com',
      'feeds.transistor.fm',
    ].includes(host)
  )
    return 'podcast';
  if (domainMatches(host, 'cambridge.org') || domainMatches(host, 'cambridgeenglish.org'))
    return 'cambridge';
  if (domainMatches(host, 'ets.org')) return 'toefl';
  return 'unknown';
}

export function resolveImportRule(
  runtime: Runtime,
  target: {
    channel: ImportChannelId;
    url?: string;
    filename?: string;
    importRuleId?: string;
  },
): ImportRule | null {
  const url = target.url ? new URL(target.url) : undefined;
  const hostname = url?.hostname.toLowerCase().replace(/\.$/u, '') ?? '';
  const localExamChannel = target.channel === 'local' ? examPackChannel(target.filename) : null;
  const extension = extname(target.filename ?? url?.pathname ?? '')
    .slice(1)
    .toLowerCase();
  const matches = (rule: ImportRule) =>
    rule.enabled &&
    (rule.match.channel === target.channel || rule.match.channel === localExamChannel) &&
    (!rule.match.hosts?.length ||
      rule.match.hosts.some((host) =>
        host.startsWith('*.') ? domainMatches(hostname, host.slice(2)) : host === hostname,
      )) &&
    (!rule.match.extensions?.length || rule.match.extensions.includes(extension));
  if (target.importRuleId) {
    const rule = requireRule(runtime, target.importRuleId);
    if (!matches(rule))
      throw new DomainError('validation_error', '导入规则已停用或不适用于此来源。');
    return rule;
  }
  const priority = (rule: ImportRule) =>
    Number(rule.match.channel === localExamChannel) * 8 +
    Number(Boolean(rule.match.hosts?.length)) * 4 +
    Number(Boolean(rule.match.extensions?.length)) * 2 +
    Number(rule.origin === 'custom');
  return (
    listImportRules(runtime)
      .filter(matches)
      .sort((a, b) => priority(b) - priority(a) || a.id.localeCompare(b.id))[0] ?? null
  );
}

export function importKindForChannel(
  channel: ImportChannelId,
  options?: Pick<ImportRuleOptions, 'kind' | 'contentType'>,
  url?: string,
): Exclude<ImportLinkKind, 'auto'> {
  if (channel === 'bilibili' || channel === 'youtube') return 'video';
  if (channel === 'direct-media') return 'audio';
  if (channel === 'cambridge' || channel === 'toefl')
    return url && importLinkFileType(url) === 'audio' ? 'audio' : 'web';
  if (channel === 'podcast' || channel === 'transcript') return 'web';
  if (options?.kind && options.kind !== 'auto') return options.kind;
  switch (options?.contentType) {
    case 'video':
    case 'bilingual_video':
      return 'video';
    case 'audio':
      return 'audio';
    case 'transcript':
    case 'document':
    case 'structured':
      return 'web';
    case 'podcast_episode':
    case 'audiobook_chapter':
    case 'dialogue':
      break;
  }
  const kind = IMPORT_CHANNELS.find((item) => item.id === channel)?.kind;
  return kind && kind !== 'auto' ? kind : 'web';
}

export function importParsingDefaults(
  contentType: ImportRuleOptions['contentType'],
): ImportRuleOptions['parsingOptions'] {
  switch (contentType) {
    case 'bilingual_video':
      return { preferSubtitles: true, preserveTimestamps: true };
    case 'podcast_episode':
    case 'dialogue':
      return { preserveSpeakers: true };
    case 'audiobook_chapter':
      return { splitSentences: true };
    default:
      return undefined;
  }
}

export function detectImportLink(
  runtime: Runtime,
  value: string,
  importRuleId?: string,
): ImportLinkDetection {
  const url = normalizeImportLink(value);
  const channel = importLinkChannel(url);
  const rule = resolveImportRule(runtime, { channel, url, importRuleId });
  return {
    url,
    channel,
    kind: importKindForChannel(channel, rule?.options, url),
    ruleId: rule?.id ?? null,
  };
}
