import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureYtDlp,
  resolveExternalAudio,
  runYtDlpProcess,
  YT_DLP_VERSION,
  YtDlpResolveError,
} from './external-audio.js';
import type { YtDlpCommandResult, YtDlpCommandRunner } from './external-audio.js';

const sourceUrl = 'https://api.soundcloud.com/tracks/246481258';
const audioUrl = 'https://cf-media.sndcdn.com/track.128.mp3?Policy=signed';
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'listening-external-audio-'));
  tempDirs.push(dir);
  return dir;
}

function infoJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    extractor: 'soundcloud',
    extractor_key: 'Soundcloud',
    _version: { version: YT_DLP_VERSION },
    duration: 128.2,
    requested_downloads: [
      {
        url: audioUrl,
        protocol: 'http',
        acodec: 'mp3',
        vcodec: 'none',
        ext: 'mp3',
        filesize_approx: 2_051_152,
      },
    ],
    ...overrides,
  });
}

function makeRunner(stdout: string): YtDlpCommandRunner {
  return vi.fn(async () => ({ stdout, stderr: '' }));
}

async function expectResolveError(
  operation: Promise<unknown>,
  code: YtDlpResolveError['code'],
): Promise<void> {
  await expect(operation).rejects.toMatchObject({ name: 'YtDlpResolveError', code });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('external SoundCloud audio resolution', () => {
  it('uses only explicit, isolated yt-dlp metadata arguments and returns one direct HTTPS audio URL', async () => {
    const runner = makeRunner(infoJson());
    const result = await resolveExternalAudio(sourceUrl, {
      binaryPath: '/test/yt-dlp',
      runner,
    });

    expect(result).toEqual({
      url: audioUrl,
      mimeType: 'audio/mpeg',
      extractor: 'soundcloud',
      version: YT_DLP_VERSION,
    });
    const [, args, timeout] = vi.mocked(runner).mock.calls[0]!;
    expect(args).toEqual(
      expect.arrayContaining([
        '--ignore-config',
        '--no-config-locations',
        '--no-plugin-dirs',
        '--no-cache-dir',
        '--no-playlist',
        '--use-extractors',
        'soundcloud',
        '--skip-download',
        '--dump-single-json',
        sourceUrl,
      ]),
    );
    expect(args).not.toContain('--cookies-from-browser');
    expect(timeout).toBe(45_000);
  });

  it.each([
    ['plain HTTP', 'http://soundcloud.com/elllo-todd/track'],
    ['non-SoundCloud host', 'https://127.0.0.1/private'],
    ['URL credentials', 'https://user:pass@soundcloud.com/track'],
  ])('rejects %s before invoking yt-dlp', async (_label, input) => {
    const runner = makeRunner(infoJson());
    await expectResolveError(
      resolveExternalAudio(input, { binaryPath: '/test/yt-dlp', runner }),
      input.startsWith('https://127') ? 'unsupported_source' : 'invalid_source_url',
    );
    expect(runner).not.toHaveBeenCalled();
  });

  it('rejects a playlist format instead of returning its manifest URL', async () => {
    const runner = makeRunner(
      infoJson({
        requested_downloads: [
          {
            url: 'https://cf-hls-media.sndcdn.com/playlist/track.m3u8?token=signed',
            protocol: 'm3u8_native',
            acodec: 'mp3',
            vcodec: 'none',
            ext: 'mp3',
          },
        ],
      }),
    );
    await expectResolveError(
      resolveExternalAudio(sourceUrl, { binaryPath: 'yt-dlp', runner }),
      'unsafe_media_url',
    );
  });

  it('rejects video-only or unknown-format metadata rather than guessing from formats[]', async () => {
    const videoRunner = makeRunner(
      infoJson({
        requested_downloads: [
          {
            url: audioUrl,
            protocol: 'https',
            acodec: 'none',
            vcodec: 'h264',
            ext: 'mp4',
          },
        ],
      }),
    );
    await expectResolveError(
      resolveExternalAudio(sourceUrl, { binaryPath: 'yt-dlp', runner: videoRunner }),
      'not_audio',
    );

    const noSelectionRunner = makeRunner(
      infoJson({ requested_downloads: [], formats: [{ url: audioUrl, acodec: 'mp3' }] }),
    );
    await expectResolveError(
      resolveExternalAudio(sourceUrl, { binaryPath: 'yt-dlp', runner: noSelectionRunner }),
      'no_direct_audio',
    );
  });

  it('enforces duration and size caps when yt-dlp provides those fields', async () => {
    const runner = makeRunner(infoJson());
    await expectResolveError(
      resolveExternalAudio(sourceUrl, {
        binaryPath: 'yt-dlp',
        runner,
        maxDurationSeconds: 120,
      }),
      'duration_limit',
    );
    await expectResolveError(
      resolveExternalAudio(sourceUrl, {
        binaryPath: 'yt-dlp',
        runner,
        maxFileSizeBytes: 1_000_000,
      }),
      'file_size_limit',
    );
  });

  it('rejects redirected audio URLs outside the approved public CDN hosts', async () => {
    const runner = makeRunner(
      infoJson({
        requested_downloads: [
          {
            url: 'https://127.0.0.1/audio.mp3',
            protocol: 'https',
            acodec: 'mp3',
            vcodec: 'none',
            ext: 'mp3',
          },
        ],
      }),
    );
    await expectResolveError(
      resolveExternalAudio(sourceUrl, { binaryPath: 'yt-dlp', runner }),
      'unsafe_media_url',
    );
  });

  it('reports a bounded process timeout', async () => {
    await expectResolveError(
      runYtDlpProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 30),
      'timeout',
    );
  });
});

describe('pinned yt-dlp installer', () => {
  it('verifies the official SHA2-256SUMS asset, installs atomically, and reuses the pinned binary', async () => {
    const dir = await makeTempDir();
    const binaryBytes = Buffer.from('official-release-binary');
    const hash = createHash('sha256').update(binaryBytes).digest('hex');
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/SHA2-256SUMS'))
        return new Response(`${hash}  yt-dlp_linux\n`, { status: 200 });
      if (url.endsWith('/yt-dlp_linux')) return new Response(binaryBytes, { status: 200 });
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    const runner: YtDlpCommandRunner = vi.fn(async () => ({
      stdout: `${YT_DLP_VERSION}\n`,
      stderr: '',
    }));

    const binaryPath = await ensureYtDlp(dir, {
      platform: 'linux',
      arch: 'x64',
      fetcher,
      runner,
    });
    expect(await readFile(binaryPath)).toEqual(binaryBytes);
    expect((await readdir(join(dir, 'tools', 'yt-dlp', YT_DLP_VERSION))).sort()).toEqual([
      'yt-dlp_linux',
    ]);
    const fetchCount = vi.mocked(fetcher).mock.calls.length;
    expect(await ensureYtDlp(dir, { platform: 'linux', arch: 'x64', fetcher, runner })).toBe(
      binaryPath,
    );
    expect(fetcher).toHaveBeenCalledTimes(fetchCount);
  });

  it('does not install a binary whose digest disagrees with the release manifest', async () => {
    const dir = await makeTempDir();
    const fetcher = vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith('/SHA2-256SUMS')
        ? new Response(`${'0'.repeat(64)}  yt-dlp_linux\n`, { status: 200 })
        : new Response('tampered', { status: 200 }),
    ) as unknown as typeof fetch;
    const runner: YtDlpCommandRunner = vi.fn(async () => ({
      stdout: `${YT_DLP_VERSION}\n`,
      stderr: '',
    }));

    await expectResolveError(
      ensureYtDlp(dir, { platform: 'linux', arch: 'x64', fetcher, runner }),
      'checksum_mismatch',
    );
    await expect(readdir(join(dir, 'tools', 'yt-dlp', YT_DLP_VERSION))).resolves.toEqual([]);
  });

  it('uses LISTENING_YT_DLP as an explicit local binary override', async () => {
    vi.stubEnv('LISTENING_YT_DLP', '/opt/custom/yt-dlp');
    await expect(ensureYtDlp(await makeTempDir())).resolves.toBe('/opt/custom/yt-dlp');
  });
});
