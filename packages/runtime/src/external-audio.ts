import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { access, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findExecutable, restrictFilePermissions } from '@listening/platform';
import { dataDirectory } from './config.js';
import {
  createDownloadFetch,
  readNetworkProxySettings,
  ytDlpEnvironment,
} from './network-proxy.js';

export const YT_DLP_VERSION = '2026.08.19';

const RELEASE_BASE = `https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}`;
const MAX_BINARY_BYTES = 64 * 1024 * 1024;
const MAX_CHECKSUM_BYTES = 128 * 1024;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_DURATION_SECONDS = 2 * 60 * 60;
const DEFAULT_MAX_FILE_SIZE_BYTES = 256 * 1024 * 1024;

export type ExternalAudioErrorCode =
  | 'invalid_source_url'
  | 'unsupported_source'
  | 'unsupported_platform'
  | 'install_failed'
  | 'checksum_mismatch'
  | 'timeout'
  | 'output_limit'
  | 'command_failed'
  | 'invalid_metadata'
  | 'extractor_mismatch'
  | 'no_direct_audio'
  | 'not_audio'
  | 'unsafe_media_url'
  | 'duration_limit'
  | 'file_size_limit';

export class YtDlpResolveError extends Error {
  constructor(
    readonly code: ExternalAudioErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'YtDlpResolveError';
  }
}

export interface ResolvedExternalAudio {
  url: string;
  mimeType: string | null;
  extractor: string;
  version: string;
}

export interface YtDlpCommandResult {
  stdout: string;
  stderr: string;
}

/** Injectable at the process boundary so resolver and installer tests need no network or binary. */
export type YtDlpCommandRunner = (
  binaryPath: string,
  args: readonly string[],
  timeoutMs: number,
  environment?: NodeJS.ProcessEnv,
) => Promise<YtDlpCommandResult>;

export interface YtDlpInstallOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  fetcher?: typeof fetch;
  runner?: YtDlpCommandRunner;
  signal?: AbortSignal;
  onDownload?: (filename: string, bytes: number, total?: number) => void;
}

export interface ResolveExternalAudioOptions extends YtDlpInstallOptions {
  binaryPath?: string;
  dataDir?: string;
  timeoutMs?: number;
  maxDurationSeconds?: number;
  maxFileSizeBytes?: number;
}

interface ReleaseAsset {
  filename: string;
  executable: boolean;
}

interface MetadataRecord {
  [key: string]: unknown;
}

export function installedYtDlpPath(dataDir = dataDirectory()): string | null {
  const override = process.env.LISTENING_YT_DLP?.trim();
  try {
    const binary =
      override ||
      join(
        dataDir,
        'tools',
        'yt-dlp',
        YT_DLP_VERSION,
        releaseAsset(process.platform, process.arch).filename,
      );
    if (statSync(binary, { throwIfNoEntry: false })?.isFile()) return binary;
    return override ? (findExecutable(override) ?? null) : null;
  } catch {
    return null;
  }
}

/** Installs and verifies the pinned official yt-dlp release inside the application data directory. */
export async function ensureYtDlp(
  dataDir = dataDirectory(),
  options: YtDlpInstallOptions = {},
): Promise<string> {
  const override = process.env.LISTENING_YT_DLP?.trim();
  if (override) return override;

  const asset = releaseAsset(options.platform ?? process.platform, options.arch ?? process.arch);
  const installDir = join(dataDir, 'tools', 'yt-dlp', YT_DLP_VERSION);
  const binaryPath = join(installDir, asset.filename);
  const runner = options.runner ?? runYtDlpProcess;
  await mkdir(installDir, { recursive: true, mode: 0o700 });

  if (await isPinnedBinary(binaryPath, runner)) return binaryPath;
  await unlink(binaryPath).catch(() => undefined);

  const network = options.fetcher ? null : createDownloadFetch(readNetworkProxySettings(dataDir));
  try {
    const fetcher = options.fetcher ?? network!.fetch;
    const checksums = await fetchReleaseFile(
      fetcher,
      `${RELEASE_BASE}/SHA2-256SUMS`,
      MAX_CHECKSUM_BYTES,
      options.signal,
    );
    const expectedHash = checksumFor(checksums.toString('utf8'), asset.filename);
    const bytes = await fetchReleaseFile(
      fetcher,
      `${RELEASE_BASE}/${asset.filename}`,
      MAX_BINARY_BYTES,
      options.signal,
      (bytes, total) => options.onDownload?.(asset.filename, bytes, total),
    );
    const actualHash = createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== expectedHash) {
      throw new YtDlpResolveError(
        'checksum_mismatch',
        `The downloaded yt-dlp ${asset.filename} failed SHA-256 verification.`,
      );
    }

    const temporaryPath = join(installDir, `.${asset.filename}.${randomUUID()}.tmp`);
    try {
      options.signal?.throwIfAborted();
      await writeFile(temporaryPath, bytes, {
        flag: 'wx',
        mode: asset.executable ? 0o700 : 0o600,
        signal: options.signal,
      });
      if (asset.executable) restrictFilePermissions(temporaryPath, 0o700);
      await rename(temporaryPath, binaryPath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      if (await isPinnedBinary(binaryPath, runner)) return binaryPath;
      throw error;
    }

    if (!(await isPinnedBinary(binaryPath, runner))) {
      await unlink(binaryPath).catch(() => undefined);
      throw new YtDlpResolveError(
        'install_failed',
        `The installed yt-dlp binary did not report version ${YT_DLP_VERSION}.`,
      );
    }
    return binaryPath;
  } catch (error) {
    if (error instanceof YtDlpResolveError) throw error;
    throw new YtDlpResolveError('install_failed', 'Could not install the pinned yt-dlp binary.', {
      cause: error,
    });
  } finally {
    await network?.close().catch(() => undefined);
  }
}

export async function resolveExternalAudio(
  inputUrl: string,
  options: ResolveExternalAudioOptions = {},
): Promise<ResolvedExternalAudio> {
  const sourceUrl = validateSourceUrl(inputUrl);
  const timeoutMs = positiveLimit(options.timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const maxDuration = positiveLimit(
    options.maxDurationSeconds,
    DEFAULT_MAX_DURATION_SECONDS,
    Number.MAX_SAFE_INTEGER,
  );
  const maxFileSize = positiveLimit(
    options.maxFileSizeBytes,
    DEFAULT_MAX_FILE_SIZE_BYTES,
    Number.MAX_SAFE_INTEGER,
  );
  const binaryPath =
    options.binaryPath ||
    process.env.LISTENING_YT_DLP?.trim() ||
    (await ensureYtDlp(options.dataDir ?? dataDirectory(), options));
  const runner = options.runner ?? runYtDlpProcess;
  const environment = ytDlpEnvironment(options.dataDir ?? dataDirectory());
  const result = await runBounded(
    runner,
    binaryPath,
    [
      '--ignore-config',
      '--no-config-locations',
      '--no-plugin-dirs',
      '--no-cache-dir',
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '--use-extractors',
      'soundcloud',
      '--format',
      'bestaudio[protocol^=http]',
      '--skip-download',
      '--dump-single-json',
      sourceUrl.toString(),
    ],
    timeoutMs,
    environment,
  );

  const info = parseMetadata(result.stdout);
  const extractor = stringValue(info.extractor) ?? stringValue(info.extractor_key);
  if (!extractor || !extractor.toLowerCase().includes('soundcloud')) {
    throw new YtDlpResolveError('extractor_mismatch', 'yt-dlp did not resolve this as SoundCloud.');
  }
  if (info._type === 'playlist' || Array.isArray(info.entries)) {
    throw new YtDlpResolveError('no_direct_audio', 'Playlist URLs are not supported.');
  }

  const selected = selectedFormat(info);
  if (!selected) {
    throw new YtDlpResolveError('no_direct_audio', 'No direct audio format is available.');
  }
  const mediaUrl = validateMediaUrl(selected.url);
  validateAudioFormat(selected, mediaUrl);

  const duration = numberValue(selected.duration ?? info.duration);
  if (duration !== null && duration > maxDuration) {
    throw new YtDlpResolveError(
      'duration_limit',
      'The audio exceeds the configured duration limit.',
    );
  }
  const size = numberValue(
    selected.filesize ?? selected.filesize_approx ?? info.filesize ?? info.filesize_approx,
  );
  if (size !== null && size > maxFileSize) {
    throw new YtDlpResolveError('file_size_limit', 'The audio exceeds the configured size limit.');
  }

  let version = stringValue(asRecord(info._version)?.version);
  if (!version) {
    const versionResult = await runBounded(runner, binaryPath, ['--version'], 5000, environment);
    version = versionResult.stdout.trim().split(/\s+/u)[0] ?? '';
  }
  if (!version) {
    throw new YtDlpResolveError('invalid_metadata', 'yt-dlp did not report its version.');
  }

  return {
    url: mediaUrl.toString(),
    mimeType: audioMimeType(selected),
    extractor,
    version,
  };
}

export const externalAudioLimits = {
  timeoutMs: DEFAULT_TIMEOUT_MS,
  maxDurationSeconds: DEFAULT_MAX_DURATION_SECONDS,
  maxFileSizeBytes: DEFAULT_MAX_FILE_SIZE_BYTES,
} as const;

function releaseAsset(platform: NodeJS.Platform, arch: string): ReleaseAsset {
  if (platform === 'linux' && arch === 'x64') return { filename: 'yt-dlp_linux', executable: true };
  if (platform === 'linux' && arch === 'arm64')
    return { filename: 'yt-dlp_linux_aarch64', executable: true };
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64'))
    return { filename: 'yt-dlp_macos', executable: true };
  if (platform === 'win32' && arch === 'x64') return { filename: 'yt-dlp.exe', executable: false };
  if (platform === 'win32' && arch === 'arm64')
    return { filename: 'yt-dlp_arm64.exe', executable: false };
  throw new YtDlpResolveError(
    'unsupported_platform',
    `No official yt-dlp binary is configured for ${platform}/${arch}.`,
  );
}

async function isPinnedBinary(binaryPath: string, runner: YtDlpCommandRunner): Promise<boolean> {
  try {
    await access(binaryPath);
    const result = await runBounded(runner, binaryPath, ['--version'], 5000);
    return result.stdout.trim().split(/\s+/u)[0] === YT_DLP_VERSION;
  } catch {
    return false;
  }
}

async function fetchReleaseFile(
  fetcher: typeof fetch,
  url: string,
  maxBytes: number,
  signal?: AbortSignal,
  report?: (bytes: number, total?: number) => void,
): Promise<Buffer> {
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(120_000);
    response = await fetcher(url, {
      redirect: 'follow',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    throw new YtDlpResolveError('install_failed', 'Could not download a yt-dlp release file.', {
      cause: error,
    });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new YtDlpResolveError(
      'install_failed',
      `yt-dlp release download returned HTTP ${response.status}.`,
    );
  }
  validateReleaseRedirect(response.url);
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/u.test(contentLength) && Number(contentLength) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new YtDlpResolveError('install_failed', 'A yt-dlp release file exceeded its size limit.');
  }
  if (!response.body)
    throw new YtDlpResolveError('install_failed', 'yt-dlp returned an empty response.');

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const expectedSize =
    contentLength && /^\d+$/u.test(contentLength) ? Number(contentLength) : undefined;
  let total = 0;
  let lastReport = -Infinity;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new YtDlpResolveError(
          'install_failed',
          'A yt-dlp release file exceeded its size limit.',
        );
      }
      chunks.push(chunk.value);
      if (performance.now() - lastReport >= 200) {
        report?.(total, expectedSize);
        lastReport = performance.now();
      }
    }
    report?.(total, expectedSize ?? total);
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    total,
  );
}

function validateReleaseRedirect(responseUrl: string): void {
  if (!responseUrl) return;
  let finalUrl: URL;
  try {
    finalUrl = new URL(responseUrl);
  } catch {
    throw new YtDlpResolveError('install_failed', 'yt-dlp returned an invalid release URL.');
  }
  const host = finalUrl.hostname.toLowerCase();
  if (
    finalUrl.protocol !== 'https:' ||
    (finalUrl.port !== '' && finalUrl.port !== '443') ||
    !(host === 'github.com' || host.endsWith('.githubusercontent.com'))
  ) {
    throw new YtDlpResolveError(
      'install_failed',
      'yt-dlp release download redirected to an unexpected host.',
    );
  }
}

function checksumFor(checksumText: string, filename: string): string {
  for (const line of checksumText.split(/\r?\n/u)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/iu.exec(line.trim());
    if (match?.[2] === filename) return match[1]!.toLowerCase();
  }
  throw new YtDlpResolveError(
    'install_failed',
    `The official SHA2-256SUMS file does not contain ${filename}.`,
  );
}

function validateSourceUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new YtDlpResolveError('invalid_source_url', 'The source URL is invalid.');
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    (url.port !== '' && url.port !== '443') ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new YtDlpResolveError('invalid_source_url', 'The source URL must be public HTTPS.');
  }
  if (host !== 'soundcloud.com' && !host.endsWith('.soundcloud.com')) {
    throw new YtDlpResolveError('unsupported_source', 'Only public SoundCloud URLs are supported.');
  }
  return url;
}

function parseMetadata(output: string): MetadataRecord {
  if (Buffer.byteLength(output, 'utf8') > MAX_STDOUT_BYTES) {
    throw new YtDlpResolveError('output_limit', 'yt-dlp metadata exceeded its output limit.');
  }
  let value: unknown;
  try {
    value = JSON.parse(output.trim());
  } catch (error) {
    throw new YtDlpResolveError('invalid_metadata', 'yt-dlp returned invalid JSON metadata.', {
      cause: error,
    });
  }
  const record = asRecord(value);
  if (!record)
    throw new YtDlpResolveError('invalid_metadata', 'yt-dlp metadata must be an object.');
  return record;
}

function selectedFormat(info: MetadataRecord): MetadataRecord | null {
  const requestedFormats = Array.isArray(info.requested_formats) ? info.requested_formats : [];
  const requestedDownloads = Array.isArray(info.requested_downloads)
    ? info.requested_downloads
    : [];
  if (requestedFormats.length > 1 || requestedDownloads.length > 1) return null;
  const selected = asRecord(requestedDownloads[0]) ?? asRecord(requestedFormats[0]);
  if (selected) return selected;
  return typeof info.url === 'string' ? info : null;
}

function validateMediaUrl(value: unknown): URL {
  if (typeof value !== 'string') {
    throw new YtDlpResolveError('no_direct_audio', 'No direct audio URL is available.');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new YtDlpResolveError('unsafe_media_url', 'yt-dlp returned an invalid media URL.');
  }
  const host = url.hostname.toLowerCase();
  const allowedHost =
    host === 'soundcloud.com' ||
    host.endsWith('.soundcloud.com') ||
    host === 'sndcdn.com' ||
    host.endsWith('.sndcdn.com');
  if (
    url.protocol !== 'https:' ||
    (url.port !== '' && url.port !== '443') ||
    !allowedHost ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname.toLowerCase().endsWith('.m3u8') ||
    url.pathname.toLowerCase().endsWith('.mpd')
  ) {
    throw new YtDlpResolveError(
      'unsafe_media_url',
      'yt-dlp did not return a direct public HTTPS audio URL.',
    );
  }
  return url;
}

function validateAudioFormat(format: MetadataRecord, url: URL): void {
  const protocol = stringValue(format.protocol)?.toLowerCase();
  const audioCodec = stringValue(format.acodec)?.toLowerCase();
  const videoCodec = stringValue(format.vcodec)?.toLowerCase();
  if (
    !['http', 'https'].includes(protocol ?? '') ||
    !audioCodec ||
    audioCodec === 'none' ||
    (videoCodec !== undefined && videoCodec !== 'none') ||
    !url.pathname.match(/\.(aac|flac|m4a|mp3|mp4|oga|ogg|opus|wav|webm)$/iu)
  ) {
    throw new YtDlpResolveError('not_audio', 'yt-dlp did not select a direct audio-only format.');
  }
  const mime = stringValue(format.mime_type);
  if (mime && !mime.split(';', 1)[0]!.trim().toLowerCase().startsWith('audio/')) {
    throw new YtDlpResolveError('not_audio', 'yt-dlp selected a non-audio MIME type.');
  }
}

function audioMimeType(format: MetadataRecord): string | null {
  const provided = stringValue(format.mime_type)?.split(';', 1)[0]?.trim().toLowerCase();
  if (provided?.startsWith('audio/')) return provided;
  const ext = (stringValue(format.audio_ext) ?? stringValue(format.ext) ?? '').toLowerCase();
  const types: Record<string, string> = {
    aac: 'audio/aac',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    mp4: 'audio/mp4',
    oga: 'audio/ogg',
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    wav: 'audio/wav',
    webm: 'audio/webm',
  };
  return types[ext] ?? null;
}

function asRecord(value: unknown): MetadataRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as MetadataRecord)
    : null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberValue(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new YtDlpResolveError(
      'invalid_metadata',
      'yt-dlp returned invalid duration or size metadata.',
    );
  }
  return value;
}

function positiveLimit(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new YtDlpResolveError('invalid_metadata', 'A positive resolver limit is required.');
  }
  return Math.min(value, maximum);
}

async function runBounded(
  runner: YtDlpCommandRunner,
  binaryPath: string,
  args: readonly string[],
  timeoutMs: number,
  environment?: NodeJS.ProcessEnv,
): Promise<YtDlpCommandResult> {
  const result = await runner(binaryPath, args, timeoutMs, environment);
  if (Buffer.byteLength(result.stdout, 'utf8') > MAX_STDOUT_BYTES) {
    throw new YtDlpResolveError('output_limit', 'yt-dlp metadata exceeded its output limit.');
  }
  return result;
}

export const runYtDlpProcess: YtDlpCommandRunner = (binaryPath, args, timeoutMs, environment) =>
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

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new YtDlpResolveError('timeout', 'yt-dlp audio resolution timed out.'));
    }, timeoutMs);
    const finish = (error?: Error, result?: YtDlpCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result!);
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        child.kill('SIGKILL');
        finish(new YtDlpResolveError('output_limit', 'yt-dlp metadata exceeded its output limit.'));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > MAX_STDERR_BYTES) {
        const excess = stderrBytes - MAX_STDERR_BYTES;
        if (excess < chunk.length) stderr.push(chunk.subarray(excess));
        else stderr.push(chunk.subarray(chunk.length - Math.min(chunk.length, MAX_STDERR_BYTES)));
        stderrBytes = MAX_STDERR_BYTES;
      } else {
        stderr.push(chunk);
      }
      if (Buffer.concat(stderr).length > MAX_STDERR_BYTES) {
        const bounded = Buffer.concat(stderr).subarray(-MAX_STDERR_BYTES);
        stderr.splice(0, stderr.length, bounded);
      }
    });
    child.on('error', (error) => {
      finish(new YtDlpResolveError('command_failed', 'Could not start yt-dlp.', { cause: error }));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        finish(
          new YtDlpResolveError(
            'command_failed',
            `yt-dlp exited with status ${code ?? 'unknown'}.`,
          ),
        );
        return;
      }
      finish(undefined, {
        stdout: Buffer.concat(stdout, stdoutBytes).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
