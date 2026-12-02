import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { mediaTool } from './media-tools.js';
import { parseSrt, parseVtt } from '@listening/materials';
import type {
  VideoCaptionProbeResult,
  VideoCaptionProbeStatus,
  VideoCaptionTrack,
} from '@listening/contracts';
import type { VideoCaptionProbeSelection } from '@listening/contracts';
import {
  assertPublicUrl,
  SafeFetchError,
  safeFetch,
  type SafeFetchOptions,
} from '@listening/sources';
import { ensureYtDlp, externalAudioLimits, YT_DLP_VERSION } from './external-audio.js';
import { selectVideoSourceParser, type VideoSourceParser } from './video-source-parsers.js';
import {
  createNetworkProxyDispatcher,
  redactProxyUserInfo,
  readNetworkProxySettings,
  ytDlpEnvironment,
} from './network-proxy.js';
import { DomainError } from '@listening/domain';

export type {
  VideoCaptionProbeResult,
  VideoCaptionProbeStatus,
  VideoCaptionTrack,
} from '@listening/contracts';
export type { VideoCaptionProbeSelection } from '@listening/contracts';

const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024;
const MAX_TOOL_TIMEOUT_MS = 120_000;
const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'webm', 'mp4']);

export interface VideoCommandResult {
  stdout: string;
  stderr: string;
}

export type VideoCommandRunner = (
  binaryPath: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
  environment?: NodeJS.ProcessEnv,
) => Promise<VideoCommandResult>;

export interface VideoImportOptions {
  language?: string;
  timeoutMs?: number;
  maxAudioBytes?: number;
  signal?: AbortSignal;
  binaryPath?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  runner?: VideoCommandRunner;
  fetcher?: typeof fetch;
  lookupAll?: SafeFetchOptions['lookupAll'];
  sourceParsers?: readonly VideoSourceParser[];
}

export interface ImportedVideoCaption {
  bytes: Uint8Array;
  format: 'vtt' | 'srt';
  language: string;
  kind: 'manual' | 'automatic';
  trackLanguage: string;
  bucket: 'subtitles' | 'automatic_captions';
  url: string;
}

export interface VideoImportResult {
  audio: Uint8Array;
  audioFilename: string;
  durationMs: number;
  title: string;
  extractor: string;
  extractorVersion: string;
  sourceUrl: string;
  caption: ImportedVideoCaption | null;
  /** Always populated by importVideoAudio; optional for older external mocks. */
  captionProbe?: VideoCaptionProbeResult;
  warnings: string[];
}

interface FormatRecord {
  url?: unknown;
  ext?: unknown;
  acodec?: unknown;
  vcodec?: unknown;
  protocol?: unknown;
  filesize?: unknown;
  filesize_approx?: unknown;
  http_headers?: unknown;
}

interface SubtitleRecord {
  url?: string;
  ext?: string;
  data?: unknown;
}

interface SelectedSubtitle {
  url?: string;
  data?: unknown;
  format: string;
  language: string;
  kind: 'manual' | 'automatic';
  trackLanguage: string;
  bucket: 'subtitles' | 'automatic_captions';
}

interface VideoMetadata {
  [key: string]: unknown;
  _type?: unknown;
  entries?: unknown;
  title?: unknown;
  id?: unknown;
  duration?: unknown;
  extractor?: unknown;
  extractor_key?: unknown;
  url?: unknown;
  ext?: unknown;
  acodec?: unknown;
  vcodec?: unknown;
  protocol?: unknown;
  filesize?: unknown;
  filesize_approx?: unknown;
  requested_downloads?: unknown;
  requested_formats?: unknown;
  subtitles?: unknown;
  automatic_captions?: unknown;
  availability?: unknown;
  need_login_subtitle?: unknown;
  http_headers?: unknown;
  webpage_url?: unknown;
}

export async function importVideoAudio(
  inputUrl: string,
  dataDir: string,
  options: VideoImportOptions = {},
): Promise<VideoImportResult> {
  const prepared = await loadVideoMetadata(inputUrl, dataDir, options);
  const { sourceUrl, sourceParser, timeoutMs, metadata, metadataResult } = prepared;
  const signal = options.signal;
  const runner = options.runner ?? runVideoCommand;
  const maxBytes = boundedAudioSize(options.maxAudioBytes);
  throwIfAborted(signal);
  if (metadata._type === 'playlist' || Array.isArray(metadata.entries))
    throw new Error('播放列表不支持导入，请提供单个视频链接。');
  const duration = numeric(metadata.duration);
  if (duration !== null && duration > externalAudioLimits.maxDurationSeconds)
    throw new Error('视频超过两小时上限。');
  const media = selectedMedia(metadata);
  const ext = normalizeExtension(media.ext);
  if (!AUDIO_EXTENSIONS.has(ext)) throw new Error('yt-dlp 未返回受支持的音频格式。');
  const approximateSize = numeric(media.filesize ?? media.filesize_approx);
  if (approximateSize !== null && approximateSize > maxBytes)
    throw new Error('视频音频超过 256 MB 上限。');
  const rawAudioUrl = stringValue(media.url);
  if (!rawAudioUrl) throw new Error('yt-dlp 未返回可下载的音频地址。');
  const audioUrl = await validateDirectUrl(rawAudioUrl, options, sourceParser, dataDir);
  const audioAllowedPorts = sourceParser.allowedResourcePorts(new URL(audioUrl));
  const requestHeaders = await safeVideoHeaders(metadata, media, sourceUrl, options);
  const audioResponse = await safeFetchVideoResource(audioUrl, dataDir, {
    allowedHosts: [new URL(audioUrl).hostname],
    allowedPorts: audioAllowedPorts,
    maxBytes,
    timeoutMs,
    signal,
    headers: requestHeaders,
    accept: 'audio/*,video/mp4,video/webm,application/octet-stream;q=0.8,*/*;q=0.1',
    fetcher: options.fetcher,
    lookupAll: options.lookupAll,
  });
  throwIfAborted(signal);

  const scratchDir = join(dataDir, 'tmp', `video-import-${randomUUID()}`);
  const inputPath = join(scratchDir, `source.${ext}`);
  const outputPath = join(scratchDir, 'audio.mp3');
  await mkdir(scratchDir, { recursive: true, mode: 0o700 });
  try {
    await writeFile(inputPath, audioResponse.bytes, { mode: 0o600, flag: 'wx' });
    const ffmpegPath = options.ffmpegPath ?? mediaTool('ffmpeg', dataDir);
    if (!ffmpegPath) throw new Error('当前平台没有可用的 FFmpeg。');
    await runner(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-i',
        inputPath,
        '-vn',
        '-map',
        '0:a:0',
        '-acodec',
        'libmp3lame',
        '-b:a',
        '128k',
        '-y',
        outputPath,
      ],
      timeoutMs,
      signal,
    );
    throwIfAborted(signal);
    const outputDetails = await stat(outputPath);
    if (outputDetails.size === 0 || outputDetails.size > maxBytes)
      throw new Error('FFmpeg 音频输出为空或超过 256 MB 上限。');
    const audio = new Uint8Array(await readFile(outputPath));
    const probePath = options.ffprobePath ?? mediaTool('ffprobe', dataDir);
    const probeResult = await runner(
      probePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', outputPath],
      Math.min(timeoutMs, 30_000),
      signal,
    );
    const durationMs = parseDurationMs(probeResult.stdout);
    const requestedLanguage = normalizeLanguage(options.language ?? 'en');
    let caption = await downloadCaption(
      metadata,
      requestedLanguage,
      timeoutMs,
      options,
      requestHeaders,
      sourceUrl,
      sourceParser,
      dataDir,
    );
    throwIfAborted(signal);
    const extractor =
      stringValue(metadata.extractor) ?? stringValue(metadata.extractor_key) ?? 'yt-dlp';
    const captionProbe = inspectVideoCaptions(
      metadata,
      metadataResult.stderr,
      sourceUrl,
      requestedLanguage,
    );
    if (!caption && captionProbe.selected) {
      captionProbe.status = 'caption_error';
      captionProbe.diagnostic = '已找到所选语言的字幕轨道，但字幕内容无法获取或解析。';
    } else if (caption) {
      captionProbe.diagnostic = `已提取 ${caption.language} ${caption.kind === 'manual' ? '人工' : '自动'}字幕。`;
      captionProbe.selected = {
        language: caption.language,
        trackLanguage: caption.trackLanguage,
        kind: caption.kind,
        bucket: caption.bucket,
        format: caption.format,
      };
    }
    return {
      audio,
      audioFilename: 'video.mp3',
      durationMs,
      title: stringValue(metadata.title) ?? stringValue(metadata.id) ?? 'Imported video',
      extractor,
      extractorVersion: YT_DLP_VERSION,
      sourceUrl,
      caption,
      captionProbe,
      warnings: caption ? [] : [captionProbe.diagnostic],
    };
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/** Inspect native and automatic caption tracks without downloading or converting media audio. */
export async function probeVideoCaptions(
  inputUrl: string,
  dataDir: string,
  options: VideoImportOptions = {},
): Promise<VideoCaptionProbeResult> {
  const { sourceUrl, metadata, metadataResult } = await loadVideoMetadata(
    inputUrl,
    dataDir,
    options,
  );
  const language = normalizeLanguage(options.language ?? 'en');
  return inspectVideoCaptions(metadata, metadataResult.stderr, sourceUrl, language);
}

/** Download only the exact caption track selected by a prior explicit probe. */
export async function downloadVideoCaptionTrack(
  inputUrl: string,
  selection: Pick<VideoCaptionProbeSelection, 'trackLanguage' | 'bucket' | 'format'>,
  dataDir: string,
  options: VideoImportOptions = {},
): Promise<ImportedVideoCaption> {
  const { sourceUrl, sourceParser, timeoutMs, metadata } = await loadVideoMetadata(
    inputUrl,
    dataDir,
    options,
  );
  const exactTrack = [
    ...subtitleRecords(metadata.subtitles, 'subtitles'),
    ...subtitleRecords(metadata.automatic_captions, 'automatic_captions'),
  ].some(
    (candidate) =>
      candidate.trackLanguage === selection.trackLanguage &&
      candidate.bucket === selection.bucket &&
      candidate.format === normalizeExtension(selection.format),
  );
  if (!exactTrack) throw new DomainError('conflict', '所选平台字幕轨已变化，请重新检查字幕轨');
  const result = await downloadCaption(
    metadata,
    normalizeLanguage(selection.trackLanguage.replace(/^ai[-_]/iu, '')),
    timeoutMs,
    options,
    await safeVideoHeaders(metadata, {}, sourceUrl, options),
    sourceUrl,
    sourceParser,
    dataDir,
    selection,
  );
  if (!result)
    throw new DomainError('validation_error', '所选平台中文字幕轨无法下载或没有有效时间');
  if (result.format !== 'srt' && result.format !== 'vtt')
    throw new DomainError('validation_error', '所选字幕轨格式暂不支持');
  return result;
}

async function loadVideoMetadata(
  inputUrl: string,
  dataDir: string,
  options: VideoImportOptions,
): Promise<{
  sourceUrl: string;
  sourceParser: VideoSourceParser;
  timeoutMs: number;
  metadata: VideoMetadata;
  metadataResult: VideoCommandResult;
}> {
  const signal = options.signal;
  throwIfAborted(signal);
  const language = normalizeLanguage(options.language ?? 'en');
  const validationDispatcher = createNetworkProxyDispatcher(readNetworkProxySettings(dataDir));
  let sourceUrl: string;
  try {
    sourceUrl = await validateVideoSource(inputUrl, options, validationDispatcher ?? undefined);
  } finally {
    await validationDispatcher?.close().catch(() => undefined);
  }
  const sourceParser = selectVideoSourceParser(sourceUrl, options.sourceParsers);
  const timeoutMs = boundedTimeout(options.timeoutMs ?? externalAudioLimits.timeoutMs);
  const runner = options.runner ?? runVideoCommand;
  const binaryPath = options.binaryPath ?? (await ensureYtDlp(dataDir));
  throwIfAborted(signal);
  const args = sourceParser.metadataArguments({ sourceUrl, language });
  const environment = ytDlpEnvironment(dataDir);
  const deadline = performance.now() + timeoutMs;
  let metadataResult: VideoCommandResult;
  try {
    metadataResult = await runner(binaryPath, args, timeoutMs, signal, environment);
  } catch (error) {
    throwIfAborted(signal);
    if (!isBilibiliEmptyFormatsError(sourceParser, error)) throw error;
    // Bilibili can intermittently return an empty play-info response. Start one fresh
    // extraction after a short pause; do not retry other failures or extend the deadline.
    const retryDelayMs = 1_000;
    if (deadline - performance.now() <= retryDelayMs) throw bilibiliEmptyFormatsError(error, false);
    await delay(retryDelayMs, undefined, { signal });
    throwIfAborted(signal);
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 0) throw bilibiliEmptyFormatsError(error, false);
    try {
      metadataResult = await runner(binaryPath, args, remainingMs, signal, environment);
    } catch (retryError) {
      throwIfAborted(signal);
      if (!isBilibiliEmptyFormatsError(sourceParser, retryError)) throw retryError;
      throw bilibiliEmptyFormatsError(retryError, true);
    }
  }
  throwIfAborted(signal);
  return {
    sourceUrl,
    sourceParser,
    timeoutMs,
    metadata: parseMetadata(metadataResult.stdout),
    metadataResult,
  };
}

function isBilibiliEmptyFormatsError(parser: VideoSourceParser, error: unknown): error is Error {
  return (
    parser.id === 'bilibili' &&
    error instanceof Error &&
    /No video formats found/iu.test(error.message)
  );
}

function bilibiliEmptyFormatsError(cause: Error, retried: boolean): Error {
  return new Error(
    `B 站未返回可下载的音视频流（No video formats found）。${
      retried ? '已自动重试 1 次，仍未获取到播放信息。' : '本次解析时间预算已用尽，未自动重试。'
    }可能是站点临时风控或视频访问限制；这条错误本身不能说明 yt-dlp 版本过旧。` +
      '请先确认原视频可以在浏览器播放，稍后在任务中重试；也可以上传本地音视频文件。',
    { cause },
  );
}

export async function validateVideoSource(
  inputUrl: string,
  options: Pick<VideoImportOptions, 'lookupAll' | 'timeoutMs'> = {},
  dispatcher?: SafeFetchOptions['dispatcher'],
): Promise<string> {
  return assertPublicUrl(inputUrl, {
    timeoutMs: options.timeoutMs,
    lookupAll: options.lookupAll,
    dispatcher,
  });
}

async function validateDirectUrl(
  inputUrl: string,
  options: Pick<VideoImportOptions, 'lookupAll' | 'timeoutMs'>,
  sourceParser: VideoSourceParser,
  dataDir: string,
): Promise<string> {
  if (!inputUrl) throw new Error('yt-dlp 未返回可下载的音频地址。');
  const url = new URL(inputUrl);
  const allowedPorts = sourceParser.allowedResourcePorts(url);
  const dispatcher = createNetworkProxyDispatcher(readNetworkProxySettings(dataDir));
  try {
    return await assertPublicUrl(inputUrl, {
      timeoutMs: options.timeoutMs,
      lookupAll: options.lookupAll,
      allowedPorts,
      dispatcher: dispatcher ?? undefined,
    });
  } finally {
    await dispatcher?.close().catch(() => undefined);
  }
}

function selectedMedia(metadata: VideoMetadata): FormatRecord {
  const requested = Array.isArray(metadata.requested_downloads)
    ? metadata.requested_downloads.map(asFormat)
    : [];
  const formats = Array.isArray(metadata.requested_formats)
    ? metadata.requested_formats.map(asFormat)
    : [];
  const selected = requested.find((format) => format.url) ?? formats.find((format) => format.url);
  return selected ?? asFormat(metadata);
}

function inspectVideoCaptions(
  metadata: VideoMetadata,
  stderr: string,
  sourceUrl: string,
  requestedLanguage: string,
): VideoCaptionProbeResult {
  const inventory = captionInventory(metadata);
  const selected = captionCandidatesForLanguage(metadata, requestedLanguage)[0] ?? null;
  const extractor =
    stringValue(metadata.extractor) ?? stringValue(metadata.extractor_key) ?? 'yt-dlp';
  const loginRequired = subtitleLoginRequired(metadata, stderr);
  let status: VideoCaptionProbeStatus;
  let diagnostic: string;
  if (selected) {
    status = 'discovered';
    diagnostic = `发现 ${selected.language} 字幕轨道（${selected.kind === 'manual' ? '人工' : '自动生成'}），尚未下载字幕内容。`;
  } else if (loginRequired) {
    status = 'login_required';
    diagnostic = '视频平台提示字幕仅登录后可用；本次未读取账号 Cookie。';
  } else if (!inventory.some((track) => track.usable)) {
    status = 'no_captions';
    diagnostic = '视频未提供可用字幕轨道。';
  } else {
    status = 'language_unavailable';
    const languages = [
      ...new Set(inventory.filter((track) => track.usable).map((track) => track.language)),
    ];
    diagnostic = `未找到 ${requestedLanguage} 字幕；视频提供的字幕语言：${languages.join(', ')}。`;
  }
  return {
    sourceUrl,
    title: stringValue(metadata.title) ?? stringValue(metadata.id) ?? 'Imported video',
    extractor,
    extractorVersion: YT_DLP_VERSION,
    requestedLanguage,
    status,
    diagnostic,
    inventory,
    selected: selected
      ? {
          language: selected.language,
          trackLanguage: selected.trackLanguage,
          kind: selected.kind,
          bucket: selected.bucket,
          format: selected.format,
        }
      : null,
  };
}

function subtitleLoginRequired(metadata: VideoMetadata, stderr: string): boolean {
  if (metadata.need_login_subtitle === true || metadata.availability === 'needs_auth') return true;
  return /subtitles? (?:are )?only available when logged in|need[_ -]?login[_ -]?subtitle|subtitle.{0,40}(?:requires? login|login required)|(?:登录|登陆).{0,20}字幕/iu.test(
    stderr,
  );
}

function captionInventory(metadata: VideoMetadata): VideoCaptionTrack[] {
  const result: VideoCaptionTrack[] = [];
  for (const [value, bucket] of [
    [metadata.subtitles, 'subtitles'],
    [metadata.automatic_captions, 'automatic_captions'],
  ] as const) {
    if (!isRecord(value)) continue;
    for (const [trackLanguage, raw] of Object.entries(value)) {
      const language = normalizedTrackLanguage(trackLanguage);
      if (!language || trackLanguage.toLowerCase() === 'danmaku') continue;
      const records = Array.isArray(raw) ? raw.filter(isRecord).map(asSubtitle) : [];
      const formats = [
        ...new Set(records.map((record) => normalizeExtension(record.ext)).filter(Boolean)),
      ];
      const hasSupportedSource = records.some((record) => isUsableSubtitleRecord(record));
      result.push({
        language,
        trackLanguage,
        kind:
          bucket === 'automatic_captions' || /^ai[-_]/iu.test(trackLanguage)
            ? 'automatic'
            : 'manual',
        bucket,
        formats,
        usable: hasSupportedSource,
      });
    }
  }
  return result.sort(
    (left, right) =>
      left.language.localeCompare(right.language) ||
      left.kind.localeCompare(right.kind) ||
      left.trackLanguage.localeCompare(right.trackLanguage),
  );
}

function captionCandidatesForLanguage(
  metadata: VideoMetadata,
  requestedLanguage: string,
): SelectedSubtitle[] {
  const candidates = [
    ...subtitleRecords(metadata.subtitles, 'subtitles'),
    ...subtitleRecords(metadata.automatic_captions, 'automatic_captions'),
  ].filter(({ language }) => recordMatchesLanguage(language, requestedLanguage));
  return candidates.sort((left, right) => {
    const kindRank = (item: SelectedSubtitle) => (item.kind === 'manual' ? 0 : 1);
    const exactRank = (item: SelectedSubtitle) =>
      item.language.toLowerCase() === requestedLanguage ? 0 : 1;
    return (
      kindRank(left) - kindRank(right) ||
      exactRank(left) - exactRank(right) ||
      left.trackLanguage.localeCompare(right.trackLanguage) ||
      left.format.localeCompare(right.format)
    );
  });
}

function subtitleRecords(value: unknown, bucket: SelectedSubtitle['bucket']): SelectedSubtitle[] {
  if (!isRecord(value)) return [];
  const result: SelectedSubtitle[] = [];
  for (const [trackLanguage, raw] of Object.entries(value)) {
    const language = normalizedTrackLanguage(trackLanguage);
    if (!language || trackLanguage.toLowerCase() === 'danmaku' || !Array.isArray(raw)) continue;
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const record = asSubtitle(item);
      if (!isUsableSubtitleRecord(record)) continue;
      const format = normalizeExtension(record.ext);
      result.push({
        ...record,
        format,
        language,
        trackLanguage,
        kind:
          bucket === 'automatic_captions' || /^ai[-_]/iu.test(trackLanguage)
            ? 'automatic'
            : 'manual',
        bucket,
      });
    }
  }
  return result;
}

function isUsableSubtitleRecord(record: SubtitleRecord): boolean {
  const format = normalizeExtension(record.ext);
  return (
    (!!record.url || record.data !== undefined) && ['vtt', 'srt', 'json', 'json3'].includes(format)
  );
}

function normalizedTrackLanguage(value: string): string | null {
  const normalized = value.trim().toLowerCase().replaceAll('_', '-').replace(/^ai-/u, '');
  return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(normalized) ? normalized : null;
}

function recordMatchesLanguage(trackLanguage: string, requestedLanguage: string): boolean {
  const normalized = normalizedTrackLanguage(trackLanguage);
  return (
    !!normalized &&
    (normalized === requestedLanguage || normalized.startsWith(`${requestedLanguage}-`))
  );
}

async function safeFetchVideoResource(url: string, dataDir: string, options: SafeFetchOptions) {
  const dispatcher = createNetworkProxyDispatcher(readNetworkProxySettings(dataDir));
  try {
    return await safeFetch(url, {
      ...options,
      ...(dispatcher ? { dispatcher } : {}),
    });
  } finally {
    await dispatcher?.close().catch(() => undefined);
  }
}

async function downloadCaption(
  metadata: VideoMetadata,
  language: string,
  timeoutMs: number,
  options: VideoImportOptions,
  headers: Readonly<Record<string, string>>,
  sourceUrl: string,
  sourceParser: VideoSourceParser,
  dataDir: string,
  exactSelection?: Pick<VideoCaptionProbeSelection, 'trackLanguage' | 'bucket' | 'format'>,
): Promise<ImportedVideoCaption | null> {
  const candidates = captionCandidatesForLanguage(metadata, language).filter(
    (candidate) =>
      !exactSelection ||
      (candidate.trackLanguage === exactSelection.trackLanguage &&
        candidate.bucket === exactSelection.bucket &&
        candidate.format === normalizeExtension(exactSelection.format)),
  );
  for (const candidate of candidates) {
    let bytes: Uint8Array;
    let responseUrl = sourceUrl;
    try {
      if (candidate.url) {
        const url = await validateDirectUrl(candidate.url, options, sourceParser, dataDir);
        const allowedPorts = sourceParser.allowedResourcePorts(new URL(url));
        const response = await safeFetchVideoResource(url, dataDir, {
          allowedHosts: [new URL(url).hostname],
          allowedPorts,
          maxBytes: MAX_SUBTITLE_BYTES,
          timeoutMs,
          signal: options.signal,
          headers,
          accept: 'text/vtt,application/x-subrip,text/plain;q=0.8,*/*;q=0.2',
          fetcher: options.fetcher,
          lookupAll: options.lookupAll,
        });
        bytes = response.bytes;
        responseUrl = response.url;
      } else {
        bytes = inlineSubtitleBytes(candidate.data, candidate.format);
      }
      let format: ImportedVideoCaption['format'] = candidate.format === 'srt' ? 'srt' : 'vtt';
      if (candidate.format === 'json' || candidate.format === 'json3') {
        bytes = jsonSubtitleToVtt(bytes);
        format = 'vtt';
      }
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const parsed = format === 'srt' ? parseSrt(decoded) : parseVtt(decoded);
      if (
        !parsed.segments.some(
          (segment) =>
            segment.text.trim() &&
            segment.timeStartMs !== null &&
            segment.timeEndMs !== null &&
            segment.timeStartMs !== undefined &&
            segment.timeEndMs !== undefined &&
            segment.timeEndMs > segment.timeStartMs,
        )
      )
        throw new Error('Video caption has no valid timed text.');
      return {
        bytes,
        format,
        language: candidate.language,
        kind: candidate.kind,
        trackLanguage: candidate.trackLanguage,
        bucket: candidate.bucket,
        url: responseUrl,
      };
    } catch (error) {
      throwIfAborted(options.signal);
      if (captionSecurityFailure(error)) throw error;
    }
  }
  return null;
}

function captionSecurityFailure(error: unknown): boolean {
  return (
    error instanceof SafeFetchError &&
    [
      'invalid_url',
      'disallowed_host',
      'private_address',
      'redirect_limit',
      'configuration',
    ].includes(error.kind)
  );
}

function asSubtitle(value: Record<string, unknown>): SubtitleRecord {
  return {
    url: stringValue(value.url) ?? undefined,
    ext: stringValue(value.ext) ?? undefined,
    data: value.data,
  };
}

function inlineSubtitleBytes(data: unknown, format: string): Uint8Array {
  let serialized: string;
  if (typeof data === 'string') serialized = data;
  else if ((format === 'json' || format === 'json3') && (isRecord(data) || Array.isArray(data)))
    serialized = JSON.stringify(data);
  else throw new Error('yt-dlp inline subtitle data is not text or JSON.');
  const bytes = new TextEncoder().encode(serialized);
  if (!bytes.byteLength || bytes.byteLength > MAX_SUBTITLE_BYTES)
    throw new Error('yt-dlp inline subtitle exceeded the size limit.');
  return bytes;
}

function jsonSubtitleToVtt(bytes: Uint8Array): Uint8Array {
  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const root = isRecord(parsed) ? parsed : null;
  const data = root && isRecord(root.data) ? root.data : null;
  const body = Array.isArray(root?.body)
    ? root.body
    : Array.isArray(data?.body)
      ? data.body
      : data && isRecord(data.subtitle) && Array.isArray(data.subtitle.body)
        ? data.subtitle.body
        : null;
  const cues: Array<{ startMs: number; endMs: number; text: string }> = [];
  if (body) {
    for (const cue of body) {
      if (!isRecord(cue)) continue;
      const start = finiteNumber(cue.from);
      const end = finiteNumber(cue.to);
      const text = stringValue(cue.content);
      if (start === null || end === null || end <= start || !text) continue;
      cues.push({ startMs: Math.round(start * 1000), endMs: Math.round(end * 1000), text });
    }
  } else if (Array.isArray(root?.events)) {
    for (const event of root.events) {
      if (!isRecord(event) || !Array.isArray(event.segs)) continue;
      const startMs = finiteNumber(event.tStartMs);
      const durationMs = finiteNumber(event.dDurationMs);
      const text = event.segs
        .filter(isRecord)
        .map((segment) => stringValue(segment.utf8) ?? '')
        .join('')
        .trim();
      if (startMs === null || durationMs === null || !text) continue;
      cues.push({ startMs: Math.round(startMs), endMs: Math.round(startMs + durationMs), text });
    }
  }
  if (!cues.length) throw new Error('Video subtitle JSON has no usable cues.');
  const vtt =
    'WEBVTT\n\n' +
    cues
      .map(({ startMs, endMs, text }) => `${vttTime(startMs)} --> ${vttTime(endMs)}\n${text}`)
      .join('\n\n') +
    '\n';
  const result = new TextEncoder().encode(vtt);
  if (result.byteLength > MAX_SUBTITLE_BYTES)
    throw new Error('Converted subtitle exceeded the limit.');
  return result;
}

function vttTime(milliseconds: number): string {
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((milliseconds % 60_000) / 1000);
  const millis = Math.floor(milliseconds % 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

async function safeVideoHeaders(
  metadata: VideoMetadata,
  media: FormatRecord,
  sourceUrl: string,
  options: Pick<VideoImportOptions, 'lookupAll' | 'timeoutMs'>,
): Promise<Record<string, string>> {
  const sources = [media.http_headers, metadata.http_headers].filter(isRecord);
  const find = (name: string): string | null => {
    for (const source of sources) {
      const entry = Object.entries(source).find(([key]) => key.toLowerCase() === name);
      if (entry) return stringValue(entry[1]);
    }
    return null;
  };
  const headers: Record<string, string> = {};
  const userAgent = find('user-agent');
  if (
    userAgent &&
    Buffer.byteLength(userAgent, 'utf8') <= 512 &&
    !/[\u0000-\u001f\u007f]/u.test(userAgent)
  )
    headers['user-agent'] = userAgent;
  const referer = find('referer');
  if (referer && Buffer.byteLength(referer, 'utf8') <= 2048) {
    try {
      const pageUrl = await assertPublicUrl(stringValue(metadata.webpage_url) ?? sourceUrl, {
        lookupAll: options.lookupAll,
        timeoutMs: options.timeoutMs,
      });
      const safeReferer = await assertPublicUrl(referer, {
        lookupAll: options.lookupAll,
        timeoutMs: options.timeoutMs,
      });
      if (hostsRelated(new URL(pageUrl).hostname, new URL(safeReferer).hostname))
        headers.referer = safeReferer;
    } catch {
      // Invalid or unrelated referers are not forwarded.
    }
  }
  return headers;
}

function hostsRelated(left: string, right: string): boolean {
  const a = left.toLowerCase().replace(/\.$/u, '');
  const b = right.toLowerCase().replace(/\.$/u, '');
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function parseMetadata(value: string): VideoMetadata {
  if (Buffer.byteLength(value, 'utf8') > MAX_METADATA_BYTES)
    throw new Error('yt-dlp metadata exceeded the output limit.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error('yt-dlp returned invalid video metadata.', { cause: error });
  }
  if (!isRecord(parsed)) throw new Error('yt-dlp video metadata must be an object.');
  return parsed;
}

function parseDurationMs(value: string): number {
  let duration: unknown;
  try {
    duration = (JSON.parse(value) as { format?: { duration?: unknown } }).format?.duration;
  } catch (error) {
    throw new Error('FFprobe returned invalid audio metadata.', { cause: error });
  }
  const seconds = numeric(duration);
  if (seconds === null || seconds <= 0 || seconds > externalAudioLimits.maxDurationSeconds)
    throw new Error('FFprobe could not read a valid audio duration.');
  return Math.round(seconds * 1000);
}

function asFormat(value: Record<string, unknown>): FormatRecord {
  return value as FormatRecord;
}

function normalizeExtension(value: unknown): string {
  const extension = stringValue(value)?.toLowerCase().replace(/^\./u, '') ?? '';
  return extension === 'm4a' || extension === 'mp4' ? extension : extension;
}

function normalizeLanguage(value: string): string {
  const language = value.trim().toLowerCase().replaceAll('_', '-');
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(language))
    throw new DomainError('validation_error', '字幕语言格式无效，请输入有效的 BCP 47 语言代码。');
  return language;
}

function boundedTimeout(value: number = externalAudioLimits.timeoutMs): number {
  if (!Number.isFinite(value) || value <= 0)
    throw new Error('A positive video timeout is required.');
  return Math.min(value, MAX_TOOL_TIMEOUT_MS);
}

function boundedAudioSize(value = externalAudioLimits.maxFileSizeBytes): number {
  if (!Number.isFinite(value) || value <= 0)
    throw new Error('A positive audio size limit is required.');
  return Math.min(value, externalAudioLimits.maxFileSizeBytes);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function finiteNumber(value: unknown): number | null {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw signal.reason instanceof Error ? signal.reason : new Error('Import cancelled.');
}

function videoToolFailure(stderr: string, code: number | null): Error {
  const detail = redactProxyUserInfo(stderr).trim();
  const normalized = detail.toLowerCase();
  let message: string;
  if (/sign in to confirm|not a bot|confirm you're not a bot/u.test(normalized)) {
    message =
      'YouTube 当前要求登录验证，自动读取未能继续。请确认视频可公开播放；仍受限时，可改用 B 站链接或本地音视频文件。听写间不会读取浏览器 Cookie';
  } else if (/no supported javascript runtime|--js-runtimes/u.test(normalized)) {
    message =
      'YouTube 解析未能使用 Node.js JavaScript 运行时。请检查 yt-dlp 与 Node 安装后重试，或改用本地音视频文件';
  } else if (/no video formats found/u.test(normalized)) {
    message =
      '视频平台未返回可下载的音视频格式。请稍后重试；若持续失败，请确认视频可播放或使用本地文件';
  } else if (/private video|video (?:is )?unavailable|has been removed/u.test(normalized)) {
    message = '视频不可访问或可能已删除/设为私有。请检查链接和公开播放权限，或使用本地音视频文件';
  } else {
    message = `视频处理工具失败（退出码 ${code ?? '未知'}）。请稍后重试，或改用本地音视频文件导入`;
  }
  return new Error(message, { cause: new Error(detail) });
}

export const runVideoCommand: VideoCommandRunner = (
  binaryPath,
  args,
  timeoutMs,
  signal,
  environment,
) =>
  new Promise((resolve, reject) => {
    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const child = spawn(binaryPath, [...args], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: environment,
    });
    const timer = setTimeout(
      () => {
        child.kill('SIGKILL');
        finish(new Error('视频处理工具响应超时，已停止。请稍后重试，或改用本地音视频文件导入'));
      },
      Math.min(timeoutMs, MAX_TOOL_TIMEOUT_MS),
    );
    const onAbort = () => {
      child.kill('SIGKILL');
      finish(signal?.reason instanceof Error ? signal.reason : new Error('Import cancelled.'));
    };
    const finish = (error?: Error, result?: VideoCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(result!);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_METADATA_BYTES) {
        child.kill('SIGKILL');
        finish(new Error('视频平台返回的元信息超过大小限制。请稍后重试或改用本地文件'));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      stderr.push(chunk);
      while (stderrBytes > MAX_STDERR_BYTES && stderr.length) {
        const first = stderr[0]!;
        const excess = stderrBytes - MAX_STDERR_BYTES;
        if (first.byteLength <= excess) {
          stderr.shift();
          stderrBytes -= first.byteLength;
        } else {
          stderr[0] = first.subarray(excess);
          stderrBytes -= excess;
        }
      }
    });
    child.once('error', (error) =>
      finish(
        new Error('无法启动视频处理工具。请检查 yt-dlp、FFmpeg 等视频工具安装后重试', {
          cause: error,
        }),
      ),
    );
    child.once('close', (code) => {
      if (code !== 0) {
        finish(videoToolFailure(Buffer.concat(stderr).toString('utf8'), code));
        return;
      }
      finish(undefined, {
        stdout: Buffer.concat(stdout, stdoutBytes).toString('utf8'),
        stderr: Buffer.concat(stderr, stderrBytes).toString('utf8'),
      });
    });
  });

/** Fetch only a progressive video stream through the same public-URL and proxy checks as audio. */
export async function downloadVideoPicture(
  inputUrl: string,
  dataDir: string,
  options: VideoImportOptions = {},
): Promise<{ bytes: Uint8Array; filename: string; sourceUrl: string }> {
  const { sourceUrl, sourceParser, metadata, timeoutMs } = await loadVideoMetadata(
    inputUrl,
    dataDir,
    options,
  );
  if (sourceParser.id === 'generic') throw new Error('画面下载仅支持 B 站与 YouTube');
  const formats = (Array.isArray(metadata.formats) ? metadata.formats : []).filter(isRecord);
  const candidates = formats
    .filter(
      (f) =>
        typeof f.vcodec === 'string' &&
        f.vcodec !== 'none' &&
        Number(f.height) > 0 &&
        Number(f.height) <= 720 &&
        ['https', 'http'].includes(String(f.protocol)) &&
        ['mp4', 'webm'].includes(String(f.ext)),
    )
    .sort((a, b) => Number(b.height) - Number(a.height));
  const media = candidates[0] as FormatRecord | undefined;
  if (!media) throw new Error('没有可安全下载的 720p 以下独立视频流，请上传原视频');
  const url = await validateDirectUrl(String(media.url), options, sourceParser, dataDir);
  const response = await safeFetchVideoResource(url, dataDir, {
    allowedHosts: [new URL(url).hostname],
    allowedPorts: sourceParser.allowedResourcePorts(new URL(url)),
    maxBytes: 256 * 1024 * 1024,
    timeoutMs,
    signal: options.signal,
    headers: await safeVideoHeaders(metadata, media, sourceUrl, options),
    fetcher: options.fetcher,
    lookupAll: options.lookupAll,
  });
  return { bytes: response.bytes, filename: 'source.' + String(media.ext), sourceUrl };
}
