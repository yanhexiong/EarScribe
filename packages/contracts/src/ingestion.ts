import type {
  ImportChannelId,
  ImportLanguageOptions,
  ImportParsingOptions,
  ImportRuleOptions,
} from './import-rules.js';
import type { TranslationImportOptions } from './translation-import.js';

/** Declarative parser plugins can be shared without executable site-specific code. */
export interface ParserRule {
  id: string;
  name: string;
  description: string;
  version: number;
  hosts: string[];
  contentSelector: string;
  titleSelector?: string;
  excludeSelectors: string[];
  audioSelector?: string;
  audioAttribute?: 'src' | 'href';
}
export interface ParserRuleInfo {
  rule: ParserRule;
  origin: 'builtin' | 'custom';
  enabled: boolean;
}
export interface ParserRuleBundle {
  schemaVersion: 1;
  rules: ParserRule[];
}
export interface UrlImportInput {
  translation?: TranslationImportOptions;
  url: string;
  kind: 'auto' | 'web' | 'audio' | 'video';
  title?: string;
  ruleId?: string;
  audioUrl?: string;
  transcriptUrl?: string;
  language?: string | ImportLanguageOptions;
  importRuleId?: string;
  contentType?: ImportRuleOptions['contentType'];
  parsingOptions?: ImportParsingOptions;
  collectionId?: string | null;
}
export interface WebImportPreview {
  url: string;
  title: string;
  text: string;
  textCharacters: number;
  channel?: ImportChannelId;
  importRuleId?: string | null;
  contentKind?: 'webpage' | 'video_metadata' | 'media_url' | 'transcript' | 'podcast';
  videoCaptions?: { status: VideoCaptionProbeStatus | 'unavailable'; trackCount: number };
  audioUrls: string[];
  episodes?: { title: string; description: string; audioUrl: string; transcriptUrl?: string }[];
  parser: string;
  ruleId: string | null;
  warnings: string[];
}

/** `auto` follows the configured document parser model for older compatible jobs. */
export type DocumentParseMode = 'auto' | 'ocr' | 'vlm';

export type VideoCaptionProbeStatus =
  'discovered' | 'login_required' | 'language_unavailable' | 'no_captions' | 'caption_error';

export interface VideoCaptionTrack {
  /** Normalized language tag, with yt-dlp's `ai-` prefix removed. */
  language: string;
  /** Original key returned by yt-dlp, such as `en`, `en-US`, or `ai-en`. */
  trackLanguage: string;
  kind: 'manual' | 'automatic';
  bucket: 'subtitles' | 'automatic_captions';
  formats: string[];
  usable: boolean;
}

export interface VideoCaptionProbeSelection {
  language: string;
  trackLanguage: string;
  kind: 'manual' | 'automatic';
  bucket: 'subtitles' | 'automatic_captions';
  format: string;
}

/** A metadata-only inventory; `discovered` does not mean the caption bytes were downloaded. */
export interface VideoCaptionProbeResult {
  sourceUrl: string;
  title: string;
  extractor: string;
  extractorVersion: string;
  requestedLanguage: string;
  status: VideoCaptionProbeStatus;
  diagnostic: string;
  inventory: VideoCaptionTrack[];
  selected: VideoCaptionProbeSelection | null;
}
