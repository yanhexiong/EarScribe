import type { ImportChannelId, ImportRule, ImportRuleOptions } from '@listening/contracts';
import type { Message } from '../../i18n/messages';

const channelNames: Record<ImportChannelId, readonly [string, string]> = {
  bilibili: ['哔哩哔哩', 'Bilibili'],
  youtube: ['YouTube', 'YouTube'],
  podcast: ['播客 / RSS', 'Podcast / RSS'],
  'direct-media': ['媒体直链', 'Direct media link'],
  transcript: ['原文链接', 'Transcript link'],
  local: ['本地媒体、字幕和文档', 'Local media, subtitles and documents'],
  cambridge: ['Cambridge', 'Cambridge'],
  toefl: ['TOEFL', 'TOEFL'],
  unknown: ['其他来源', 'Other sources'],
};

const channelDescriptions: Partial<Record<ImportChannelId, readonly [string, string]>> = {
  bilibili: [
    '导入 BV、AV 视频或 b23.tv 分享链接',
    'Import BV or AV videos and b23.tv share links.',
  ],
  youtube: [
    '导入视频、Shorts 或 youtu.be 分享链接',
    'Import videos, Shorts and youtu.be share links.',
  ],
  podcast: ['导入包含音频的播客页面或 RSS 订阅', 'Import podcast pages with audio and RSS feeds.'],
  'direct-media': ['导入直链音频或视频的音轨', 'Import directly linked audio and video tracks.'],
  transcript: [
    '导入纯文本、字幕或可提取文字的文档',
    'Import plain text, subtitles and documents with extractable text.',
  ],
  local: ['上传本地音视频、字幕或文档', 'Upload local audio, video, subtitles and documents.'],
  cambridge: [
    '导入已配对的 Cambridge 音频和原文',
    'Import matched Cambridge audio and transcripts.',
  ],
  toefl: ['导入已配对的 TOEFL 音频和原文', 'Import matched TOEFL audio and transcripts.'],
};

const presetNames: Record<string, readonly [string, string]> = {
  youtube: ['YouTube 英语视频（优先字幕）', 'YouTube English video (subtitles first)'],
  bilibili: ['B站英语 / 双语学习视频', 'Bilibili English / bilingual video'],
  podcast: ['英语播客 / RSS', 'English podcast / RSS'],
  'direct-media': ['英语直链音频', 'Direct English audio'],
  cambridge: ['剑桥雅思听力系列', 'Cambridge IELTS listening series'],
  toefl: ['托福 TPO 听力材料', 'TOEFL TPO listening packs'],
  'local-video-ocr': ['本地视频画面字幕', 'Local video with on-screen subtitles'],
  'local-audio-script': ['本地音频与原文', 'Local audio with transcript'],
  'local-bilingual': ['本地双语字幕', 'Local bilingual subtitles'],
};

const presetDescriptions: Record<string, readonly [string, string]> = {
  'local-video-ocr': [
    '保留字幕时间轴，允许在视频中识别画面字幕。',
    'Keep subtitle timing and enable on-screen subtitle recognition.',
  ],
  'local-audio-script': [
    '将音频与独立文稿、字幕或粘贴文字配对。',
    'Pair audio with a transcript, subtitle file, or pasted text.',
  ],
  'local-bilingual': [
    '保留字幕时间轴，将中英文分到原文与译文。',
    'Keep cue timing and separate English source from Chinese translation.',
  ],
};

export const kindLabels = {
  auto: ['自动识别', 'Auto detect'],
  web: ['网页', 'Web page'],
  audio: ['音频', 'Audio'],
  video: ['视频', 'Video'],
} as const;
export const contentLabels = {
  ...kindLabels,
  transcript: ['原文或字幕', 'Transcript or subtitles'],
  document: ['文档', 'Document'],
  structured: ['结构化数据', 'Structured data'],
  bilingual_video: ['双语视频', 'Bilingual video'],
  podcast_episode: ['播客单集', 'Podcast episode'],
  audiobook_chapter: ['有声书章节', 'Audiobook chapter'],
  dialogue: ['对话与访谈', 'Dialogue and interview'],
} as const;
export const bilingualLabels = {
  auto: ['自动判断', 'Auto detect'],
  separate: ['分离原文与译文', 'Separate source and translation'],
  preserve: ['保留双语内容', 'Preserve bilingual text'],
  'source-only': ['只保留原文', 'Keep source only'],
} as const;

export function channelName(channel: ImportChannelId, t: Message): string {
  return t(...channelNames[channel]);
}

export function localizedLabel(t: Message, [zh, en]: readonly [string, string]) {
  return t(zh, en);
}
export function ruleName(rule: ImportRule, t: Message): string {
  if (rule.origin !== 'builtin') return rule.name;
  const preset = presetNames[rule.id];
  return preset ? t(...preset) : channelName(rule.match.channel, t);
}
export function ruleDescription(rule: ImportRule, t: Message): string {
  const builtinDescription = presetDescriptions[rule.id] ?? channelDescriptions[rule.match.channel];
  return rule.origin === 'builtin' && builtinDescription
    ? t(...builtinDescription)
    : (rule.description ?? '');
}

function languageName(tag: string): string {
  const normalized = tag.toLowerCase();
  return normalized === 'auto' ? '' : tag;
}

export function summarizeOptions(options: ImportRuleOptions, t: Message): string {
  const language = options.language?.sourceLanguage;
  const target = options.language?.translationLanguage;
  const parsing = options.parsingOptions;
  return [
    !options.contentType && options.kind && localizedLabel(t, kindLabels[options.kind]),
    options.contentType && localizedLabel(t, contentLabels[options.contentType]),
    language && languageName(language) && t('原文 {0}', 'Source {0}', [language]),
    target && languageName(target) && t('译文 {0}', 'Translation {0}', [target]),
    options.language?.bilingualHandling &&
      localizedLabel(t, bilingualLabels[options.language.bilingualHandling]),
    parsing?.preferSubtitles && t('优先使用字幕', 'Prefer subtitles'),
    parsing?.enableOcr === true && t('允许 OCR', 'Allow OCR'),
    parsing?.enableOcr === false && t('禁用 OCR', 'Disable OCR'),
    parsing?.documentParseMode === 'ocr' && t('使用 OCR 解析文档', 'Parse documents with OCR'),
    parsing?.documentParseMode === 'vlm' &&
      t('使用视觉模型解析文档', 'Parse documents with a vision model'),
    parsing?.splitSentences && t('自动断句', 'Split sentences'),
    parsing?.preserveSpeakers && t('保留说话人', 'Preserve speaker labels'),
    parsing?.preserveTimestamps && t('保留时间戳', 'Preserve timestamps'),
  ]
    .filter(Boolean)
    .join(' · ');
}
