import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  downloadVideoPicture,
  downloadVideoCaptionTrack,
  importVideoAudio,
  probeVideoCaptions,
  runVideoCommand,
  validateVideoSource,
  type VideoCommandRunner,
} from './video-import.js';
import { updateNetworkProxyConfig } from './network-proxy.js';

const directories: string[] = [];

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'listening-video-import-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const publicLookup = async (hostname: string) =>
  hostname === 'private.example.test'
    ? [{ address: '127.0.0.1', family: 4 }]
    : [{ address: '93.184.216.34', family: 4 }];

function metadata(overrides: Record<string, unknown> = {}) {
  return {
    id: 'video-123',
    title: 'A listening lesson',
    extractor: 'Youtube',
    duration: 120,
    requested_downloads: [
      {
        url: 'https://cdn.example.test/audio.webm',
        ext: 'webm',
        acodec: 'opus',
        vcodec: 'none',
        protocol: 'https',
        filesize: 100,
      },
    ],
    subtitles: {
      en: [{ url: 'https://captions.example.test/manual.vtt', ext: 'vtt' }],
      'en-US': [{ url: 'https://captions.example.test/us.srt', ext: 'srt' }],
    },
    automatic_captions: {
      en: [{ url: 'https://captions.example.test/automatic.vtt', ext: 'vtt' }],
    },
    ...overrides,
  };
}

function fakeRunner(
  info: Record<string, unknown>,
  onInvocation?: (binary: string, args: readonly string[], environment?: NodeJS.ProcessEnv) => void,
): VideoCommandRunner {
  return async (binary, args, _timeoutMs, _signal, environment) => {
    onInvocation?.(binary, args, environment);
    if (binary === '/fake/yt-dlp') return { stdout: JSON.stringify(info), stderr: '' };
    if (binary === '/fake/ffmpeg') {
      await writeFile(args.at(-1)!, Buffer.from('mp3-data'));
      return { stdout: '', stderr: '' };
    }
    if (binary === '/fake/ffprobe')
      return { stdout: JSON.stringify({ format: { duration: '2.5' } }), stderr: '' };
    throw new Error('Unexpected command: ' + binary);
  };
}

describe('importVideoAudio', () => {
  it('downloads only the selected Chinese caption track identity', async () => {
    const dataDir = await makeDirectory();
    const result = await downloadVideoCaptionTrack(
      'https://www.bilibili.com/video/BV123',
      { trackLanguage: 'zh-Hans', bucket: 'subtitles', format: 'srt' },
      dataDir,
      {
        binaryPath: '/fake/yt-dlp',
        runner: fakeRunner(
          metadata({
            subtitles: {
              'zh-Hans': [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\n你好。\n' }],
              'zh-Hant': [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\n你好嗎？\n' }],
            },
            automatic_captions: {},
          }),
        ),
        lookupAll: publicLookup,
      },
    );
    expect(result).toMatchObject({
      format: 'srt',
      trackLanguage: 'zh-Hans',
      bucket: 'subtitles',
    });
    expect(new TextDecoder().decode(result.bytes)).toContain('你好。');
  });

  it('normalizes the ai- language prefix while retaining its exact track identity', async () => {
    const result = await downloadVideoCaptionTrack(
      'https://www.bilibili.com/video/BV123',
      { trackLanguage: 'ai-zh-Hans', bucket: 'automatic_captions', format: 'vtt' },
      await makeDirectory(),
      {
        binaryPath: '/fake/yt-dlp',
        runner: fakeRunner(
          metadata({
            subtitles: {},
            automatic_captions: {
              'ai-zh-Hans': [
                { ext: 'vtt', data: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n你好。\n' },
              ],
            },
          }),
        ),
        lookupAll: publicLookup,
      },
    );

    expect(result).toMatchObject({
      trackLanguage: 'ai-zh-Hans',
      bucket: 'automatic_captions',
      format: 'vtt',
    });
    expect(new TextDecoder().decode(result.bytes)).toContain('你好。');
  });

  it('rejects a caption track identity that was not in the inspected inventory', async () => {
    await expect(
      downloadVideoCaptionTrack(
        'https://www.bilibili.com/video/BV123',
        { trackLanguage: 'zh-Hans', bucket: 'subtitles', format: 'srt' },
        await makeDirectory(),
        {
          binaryPath: '/fake/yt-dlp',
          runner: fakeRunner(metadata({ subtitles: {}, automatic_captions: {} })),
          lookupAll: publicLookup,
        },
      ),
    ).rejects.toThrow('所选平台字幕轨已变化');
  });

  it('passes the explicit authenticated proxy to yt-dlp without exposing credentials in arguments', async () => {
    const dataDir = await makeDirectory();
    updateNetworkProxyConfig(dataDir, {
      expectedVersion: 1,
      enabled: true,
      url: 'socks5h://127.0.0.1:1080',
      username: 'proxy user',
      password: 'private@secret',
    });
    let metadataArgs: readonly string[] = [];
    let metadataEnvironment: NodeJS.ProcessEnv | undefined;
    const runner = fakeRunner(metadata(), (binary, args, environment) => {
      if (binary === '/fake/yt-dlp') {
        metadataArgs = args;
        metadataEnvironment = environment;
      }
    });

    await probeVideoCaptions('https://www.youtube.com/watch?v=video-123', dataDir, {
      binaryPath: '/fake/yt-dlp',
      runner,
      lookupAll: publicLookup,
    });

    expect(metadataEnvironment?.HTTPS_PROXY).toBe(
      'socks5h://proxy%20user:private%40secret@127.0.0.1:1080',
    );
    expect(metadataEnvironment?.NO_PROXY).toBe('');
    expect(metadataArgs).toContain('--js-runtimes');
    expect(metadataArgs).toContain(`node:${process.execPath}`);
    expect(metadataArgs.some((argument) => argument.includes('private@secret'))).toBe(false);
  });

  it('uses one safe audio URL, prefers manual English captions, and extracts only local bytes', async () => {
    const dataDir = await makeDirectory();
    const requested: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      return url.includes('manual.vtt')
        ? new Response('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello there.', {
            headers: { 'content-type': 'text/vtt' },
          })
        : new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'content-type': 'audio/webm' },
          });
    });
    const ytDlpCalls: string[][] = [];
    const runner = fakeRunner(metadata(), (binary, args) => {
      if (binary === '/fake/yt-dlp') ytDlpCalls.push([...args]);
    });

    const result = await importVideoAudio('https://www.youtube.com/watch?v=video-123', dataDir, {
      binaryPath: '/fake/yt-dlp',
      ffmpegPath: '/fake/ffmpeg',
      ffprobePath: '/fake/ffprobe',
      runner,
      fetcher,
      lookupAll: publicLookup,
    });

    expect(result.audio).toEqual(new Uint8Array(Buffer.from('mp3-data')));
    expect(result.audioFilename).toBe('video.mp3');
    expect(result.durationMs).toBe(2500);
    expect(result.title).toBe('A listening lesson');
    expect(result.caption?.kind).toBe('manual');
    expect(result.caption?.language).toBe('en');
    expect(result.captionProbe).toMatchObject({
      status: 'discovered',
      selected: { language: 'en', trackLanguage: 'en', kind: 'manual', bucket: 'subtitles' },
    });
    expect(new TextDecoder().decode(result.caption?.bytes)).toContain('Hello there.');
    expect(requested).toEqual([
      'https://cdn.example.test/audio.webm',
      'https://captions.example.test/manual.vtt',
    ]);
    expect(result.warnings).toEqual([]);
    expect(ytDlpCalls).toHaveLength(1);
    expect(ytDlpCalls[0]).toEqual(
      expect.arrayContaining([
        '--write-subs',
        '--write-auto-subs',
        '--sub-langs',
        'en,en.*,ai-en,ai-en.*',
        '--simulate',
        '--dump-single-json',
      ]),
    );
  });

  it('probes Bilibili ai-en tracks without downloading audio and excludes danmaku', async () => {
    const dataDir = await makeDirectory();
    let metadataArgs: readonly string[] = [];
    const runner: VideoCommandRunner = async (_binary, args) => {
      metadataArgs = args;
      return {
        stdout: JSON.stringify(
          metadata({
            extractor: 'BiliBili',
            webpage_url: 'https://www.bilibili.com/video/BV1BpJrz7EUL/',
            subtitles: {
              'ai-en': [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\nHello\n' }],
              'zh-Hans': [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\n你好\n' }],
              danmaku: [{ ext: 'xml', data: '<i />' }],
            },
            automatic_captions: {},
          }),
        ),
        stderr: '',
      };
    };

    const result = await probeVideoCaptions(
      'https://www.bilibili.com/video/BV1BpJrz7EUL/',
      dataDir,
      { binaryPath: '/fake/yt-dlp', runner, lookupAll: publicLookup },
    );

    expect(result).toMatchObject({
      title: 'A listening lesson',
      extractor: 'BiliBili',
      requestedLanguage: 'en',
      status: 'discovered',
      selected: {
        language: 'en',
        trackLanguage: 'ai-en',
        kind: 'automatic',
        bucket: 'subtitles',
        format: 'srt',
      },
    });
    expect(result.inventory).toContainEqual({
      language: 'en',
      trackLanguage: 'ai-en',
      kind: 'automatic',
      bucket: 'subtitles',
      formats: ['srt'],
      usable: true,
    });
    expect(result.inventory.some((track) => track.trackLanguage === 'danmaku')).toBe(false);
    expect(metadataArgs).toContain('--skip-download');
  });

  it('reports unavailable English separately from login-required captions and never falls back to Chinese', async () => {
    const dataDir = await makeDirectory();
    const runWith =
      (stderr: string): VideoCommandRunner =>
      async () => ({
        stdout: JSON.stringify(
          metadata({
            subtitles: {
              'zh-Hans': [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\n你好\n' }],
            },
            automatic_captions: {},
          }),
        ),
        stderr,
      });

    const unavailable = await probeVideoCaptions('https://www.bilibili.com/video/BV123', dataDir, {
      binaryPath: '/fake/yt-dlp',
      runner: runWith(''),
      lookupAll: publicLookup,
    });
    expect(unavailable.status).toBe('language_unavailable');
    expect(unavailable.selected).toBeNull();
    expect(unavailable.diagnostic).toContain('zh-hans');

    const login = await probeVideoCaptions('https://www.bilibili.com/video/BV123', dataDir, {
      binaryPath: '/fake/yt-dlp',
      runner: runWith('WARNING: Subtitles are only available when logged in. SESSDATA=secret'),
      lookupAll: publicLookup,
    });
    expect(login.status).toBe('login_required');
    expect(login.diagnostic).toBe('视频平台提示字幕仅登录后可用；本次未读取账号 Cookie。');
    expect(login.diagnostic).not.toContain('SESSDATA');
  });

  it('prefers native manual English and falls back to ai-en when its content is malformed', async () => {
    const dataDir = await makeDirectory();
    const fetcher = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/webm' } }),
    );
    const runner = fakeRunner(
      metadata({
        subtitles: {
          en: [
            { ext: 'json', data: { body: [] } },
            { ext: 'srt', data: '<html>Login required</html>' },
            { ext: 'vtt', data: 'WEBVTT\n\n' },
          ],
          'ai-en': [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\nAI caption\n' }],
        },
        automatic_captions: {
          en: [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\nOther auto\n' }],
        },
      }),
    );

    const result = await importVideoAudio('https://www.bilibili.com/video/BV123', dataDir, {
      binaryPath: '/fake/yt-dlp',
      ffmpegPath: '/fake/ffmpeg',
      ffprobePath: '/fake/ffprobe',
      runner,
      fetcher,
      lookupAll: publicLookup,
    });

    expect(result.caption?.kind).toBe('automatic');
    expect(result.caption?.trackLanguage).toBe('ai-en');
    expect(result.captionProbe?.selected).toMatchObject({
      trackLanguage: 'ai-en',
      kind: 'automatic',
    });
    expect(result.captionProbe?.diagnostic).toContain('已提取 en 自动字幕');
    expect(new TextDecoder().decode(result.caption?.bytes)).toContain('AI caption');
  });

  it('normalizes underscore language tags in requests and Bilibili track keys', async () => {
    const result = await probeVideoCaptions(
      'https://www.bilibili.com/video/BV123',
      await makeDirectory(),
      {
        language: 'en_US',
        binaryPath: '/fake/yt-dlp',
        runner: fakeRunner(
          metadata({
            subtitles: {
              'ai-en_US': [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,000\nHello\n' }],
            },
            automatic_captions: {},
          }),
        ),
        lookupAll: publicLookup,
      },
    );
    expect(result.requestedLanguage).toBe('en-us');
    expect(result.selected).toMatchObject({ language: 'en-us', trackLanguage: 'ai-en_US' });
  });

  it('rejects private subtitle destinations and refuses playlists or excessive durations', async () => {
    const dataDir = await makeDirectory();
    const fetcher = vi.fn(async (_input: RequestInfo | URL) => new Response(new Uint8Array([1])));
    await expect(
      importVideoAudio('https://www.youtube.com/watch?v=video-123', dataDir, {
        binaryPath: '/fake/yt-dlp',
        ffmpegPath: '/fake/ffmpeg',
        ffprobePath: '/fake/ffprobe',
        runner: fakeRunner(
          metadata({
            automatic_captions: {
              en: [{ url: 'https://private.example.test/secret.vtt', ext: 'vtt' }],
            },
            subtitles: {},
          }),
        ),
        fetcher,
        lookupAll: publicLookup,
      }),
    ).rejects.toThrow('non-public network address');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://cdn.example.test/audio.webm');

    await expect(
      importVideoAudio('https://www.youtube.com/watch?v=video-123', dataDir, {
        binaryPath: '/fake/yt-dlp',
        runner: fakeRunner(metadata({ _type: 'playlist', entries: [] })),
        lookupAll: publicLookup,
      }),
    ).rejects.toThrow('播放列表');
    await expect(
      importVideoAudio('https://www.youtube.com/watch?v=video-123', dataDir, {
        binaryPath: '/fake/yt-dlp',
        runner: fakeRunner(metadata({ duration: 10_000 })),
        lookupAll: publicLookup,
      }),
    ).rejects.toThrow('两小时');
  });

  it('honors cancellation before resolving a video tool', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled by test'));
    const runner = vi.fn(fakeRunner(metadata()));
    await expect(
      importVideoAudio('https://www.youtube.com/watch?v=video-123', await makeDirectory(), {
        signal: controller.signal,
        binaryPath: '/fake/yt-dlp',
        runner,
        lookupAll: publicLookup,
      }),
    ).rejects.toThrow('cancelled by test');
    expect(runner).not.toHaveBeenCalled();
  });

  it('accepts any explicit yt-dlp video host only after public HTTPS validation', async () => {
    await expect(
      validateVideoSource('https://video.example.test/watch/1', { lookupAll: publicLookup }),
    ).resolves.toBe('https://video.example.test/watch/1');
    await expect(
      validateVideoSource('https://private.example.test/watch/1', { lookupAll: publicLookup }),
    ).rejects.toThrow('non-public network address');
  });

  it('converts inline Bilibili JSON subtitle data to timed WebVTT and forwards only safe headers', async () => {
    const dataDir = await makeDirectory();
    const fetchHeaders: Headers[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchHeaders.push(new Headers(init?.headers));
      const url = String(input);
      if (url.endsWith('.json'))
        return new Response(
          JSON.stringify({
            body: [
              { from: 0, to: 1.25, content: '第一句字幕' },
              { from: 1.25, to: 2.5, content: '第二句字幕' },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/webm' } });
    });
    const runner = fakeRunner(
      metadata({
        webpage_url: 'https://www.bilibili.com/video/BV123',
        http_headers: {
          'User-Agent': 'BiliDesktop/1.0',
          Referer: 'https://www.bilibili.com/video/BV123',
          Cookie: 'SESSDATA=must-not-forward',
          Authorization: 'Bearer must-not-forward',
          'X-Forwarded-For': '127.0.0.1',
        },
        subtitles: {},
        automatic_captions: {
          'zh-Hans': [{ url: 'https://captions.example.test/subtitle.json', ext: 'json' }],
        },
      }),
    );

    const result = await importVideoAudio('https://www.bilibili.com/video/BV123', dataDir, {
      language: 'zh-Hans',
      binaryPath: '/fake/yt-dlp',
      ffmpegPath: '/fake/ffmpeg',
      ffprobePath: '/fake/ffprobe',
      runner,
      fetcher,
      lookupAll: publicLookup,
    });

    expect(result.caption?.format).toBe('vtt');
    expect(new TextDecoder().decode(result.caption?.bytes)).toContain(
      '00:00:00.000 --> 00:00:01.250\n第一句字幕',
    );
    expect(new TextDecoder().decode(result.caption?.bytes)).toContain('第二句字幕');
    expect(fetchHeaders[0]?.get('user-agent')).toBe('BiliDesktop/1.0');
    expect(fetchHeaders[0]?.get('referer')).toBe('https://www.bilibili.com/video/BV123');
    expect(fetchHeaders[0]?.get('cookie')).toBeNull();
    expect(fetchHeaders[0]?.get('authorization')).toBeNull();
    expect(fetchHeaders[0]?.get('x-forwarded-for')).toBeNull();
  });

  it('accepts inline Bilibili SRT caption text without making a caption request', async () => {
    const dataDir = await makeDirectory();
    const requested: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/webm' } });
    });
    const runner = fakeRunner(
      metadata({
        webpage_url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        subtitles: {
          en: [{ ext: 'srt', data: '1\n00:00:00,000 --> 00:00:01,200\nInline caption\n' }],
        },
        automatic_captions: {},
      }),
    );

    const result = await importVideoAudio('https://www.bilibili.com/video/BV1xx411c7mD', dataDir, {
      language: 'en',
      binaryPath: '/fake/yt-dlp',
      ffmpegPath: '/fake/ffmpeg',
      ffprobePath: '/fake/ffprobe',
      runner,
      fetcher,
      lookupAll: publicLookup,
    });

    expect(result.caption).toMatchObject({
      format: 'srt',
      kind: 'manual',
      language: 'en',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    });
    expect(new TextDecoder().decode(result.caption?.bytes)).toContain('Inline caption');
    expect(requested).toEqual(['https://cdn.example.test/audio.webm']);
  });

  it('imports the reported Bilibili media endpoint on HTTPS 8082 under the Bilibili parser', async () => {
    const dataDir = await makeDirectory();
    const requested: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return String(input).endsWith('.vtt')
        ? new Response('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nA caption.', {
            headers: { 'content-type': 'text/vtt' },
          })
        : new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'content-type': 'audio/mp4' },
          });
    });
    const runner = fakeRunner(
      metadata({
        extractor: 'BiliBili',
        webpage_url: 'https://www.bilibili.com/video/BV1AqaE6kES6/',
        requested_downloads: [
          {
            url: 'https://xy106x117x209x68xy.mcdn.bilivideo.cn:8082/audio.m4a',
            ext: 'm4a',
            acodec: 'aac',
            vcodec: 'none',
            protocol: 'https',
          },
        ],
        subtitles: {
          en: [
            {
              url: 'https://subtitles.bilivideo.cn:8082/caption.vtt',
              ext: 'vtt',
            },
          ],
        },
        automatic_captions: {},
      }),
    );

    const result = await importVideoAudio('https://www.bilibili.com/video/BV1AqaE6kES6/', dataDir, {
      binaryPath: '/fake/yt-dlp',
      ffmpegPath: '/fake/ffmpeg',
      ffprobePath: '/fake/ffprobe',
      runner,
      fetcher,
      lookupAll: publicLookup,
    });

    expect(result).toMatchObject({ extractor: 'BiliBili', caption: { format: 'vtt' } });
    expect(requested).toEqual([
      'https://xy106x117x209x68xy.mcdn.bilivideo.cn:8082/audio.m4a',
      'https://subtitles.bilivideo.cn:8082/caption.vtt',
    ]);
  });

  it('does not extend Bilibili port access to arbitrary yt-dlp URLs', async () => {
    const dataDir = await makeDirectory();
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    const runner = fakeRunner(
      metadata({
        requested_downloads: [
          {
            url: 'https://cdn.attacker.test:8082/audio.m4a',
            ext: 'm4a',
            acodec: 'aac',
            vcodec: 'none',
            protocol: 'https',
          },
        ],
        subtitles: {},
        automatic_captions: {},
      }),
    );

    await expect(
      importVideoAudio('https://www.bilibili.com/video/BV1AqaE6kES6/', dataDir, {
        binaryPath: '/fake/yt-dlp',
        runner,
        fetcher,
        lookupAll: publicLookup,
      }),
    ).rejects.toThrow('default port');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('converts inline JSON3 caption objects to WebVTT', async () => {
    const dataDir = await makeDirectory();
    const fetcher = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'content-type': 'audio/webm' },
        }),
    );
    const runner = fakeRunner(
      metadata({
        subtitles: {},
        automatic_captions: {
          en: [
            {
              ext: 'json3',
              data: {
                events: [
                  { tStartMs: 0, dDurationMs: 1250, segs: [{ utf8: 'Inline JSON3 caption' }] },
                ],
              },
            },
          ],
        },
      }),
    );

    const result = await importVideoAudio('https://www.youtube.com/watch?v=video-123', dataDir, {
      binaryPath: '/fake/yt-dlp',
      ffmpegPath: '/fake/ffmpeg',
      ffprobePath: '/fake/ffprobe',
      runner,
      fetcher,
      lookupAll: publicLookup,
    });

    expect(result.caption?.format).toBe('vtt');
    expect(new TextDecoder().decode(result.caption?.bytes)).toContain(
      '00:00:00.000 --> 00:00:01.250\nInline JSON3 caption',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('video tool diagnostics', () => {
  it('returns a concise Chinese error and keeps redacted stderr as an internal cause', async () => {
    const stderr = 'proxy failure for https://proxy-user:private-secret@proxy.example:8443';
    const script = `process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = 1`;
    let failure: Error | undefined;
    try {
      await runVideoCommand(process.execPath, ['-e', script], 5000);
    } catch (error) {
      if (error instanceof Error) failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).toContain('视频处理工具失败');
    expect(failure?.message).not.toContain('private-secret');
    expect((failure?.cause as Error).message).toContain('https://[redacted]@proxy.example:8443');
    expect((failure?.cause as Error).message).not.toContain('private-secret');
  });

  it.each([
    [
      'a video that the platform reports as unavailable',
      'ERROR: [youtube] HnGvN8WJXU8: This video is unavailable',
      '视频不可访问或可能已删除/设为私有',
    ],
    [
      'unavailable download formats on any source',
      'ERROR: [youtube] No video formats found!',
      '视频平台未返回可下载的音视频格式',
    ],
    [
      'javascript-runtime warning',
      '[youtube] No supported JavaScript runtime could be found. Only deno is enabled by default; add --js-runtimes RUNTIME[:PATH].',
      'Node.js JavaScript 运行时',
    ],
    [
      'YouTube bot verification',
      'WARNING: No supported JavaScript runtime could be found. ERROR: Sign in to confirm you are not a bot. Use --cookies-from-browser.',
      'YouTube 当前要求登录验证',
    ],
  ])('maps %s diagnostics to short actionable Chinese errors', async (_label, stderr, message) => {
    const script = `process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = 1`;
    const failure = await runVideoCommand(process.execPath, ['-e', script], 5000).catch(
      (error: Error) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain(message);
    expect((failure as Error).message).not.toContain('Sign in to confirm');
    expect((failure as Error).message).not.toContain('--cookies-from-browser');
    expect((failure as Error).cause).toBeInstanceOf(Error);
  });
});

describe('Bilibili empty-format recovery', () => {
  const sourceUrl = 'https://www.bilibili.com/video/BV1ceYR65ERT';
  const noFormats = new Error(
    'Video import tool exited with status 1: ERROR: [BiliBili] BV1ceYR65ERT: No video formats found!; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using yt-dlp -U',
  );

  it.each(['audio', 'picture', 'captions'] as const)(
    'recovers %s after one empty-format response using the remaining time budget',
    async (kind) => {
      const dataDir = await makeDirectory();
      const info = metadata({
        formats: [
          {
            url: 'https://cdn.example.test/video.mp4',
            vcodec: 'h264',
            height: 720,
            ext: 'mp4',
            protocol: 'https',
          },
        ],
      });
      const successfulRunner = fakeRunner(info);
      let attempts = 0;
      const runner = vi.fn<VideoCommandRunner>(async (...args) => {
        if (args[0] === '/fake/yt-dlp' && ++attempts === 1) throw noFormats;
        return successfulRunner(...args);
      });
      const options = {
        binaryPath: '/fake/yt-dlp',
        ffmpegPath: '/fake/ffmpeg',
        ffprobePath: '/fake/ffprobe',
        runner,
        lookupAll: publicLookup,
        timeoutMs: 10_000,
        fetcher: vi.fn(async () => new Response(Buffer.from('media'))),
      };
      if (kind === 'audio') {
        expect(
          (await importVideoAudio(sourceUrl, dataDir, options)).audio.byteLength,
        ).toBeGreaterThan(0);
      } else if (kind === 'picture') {
        expect(
          (await downloadVideoPicture(sourceUrl, dataDir, options)).bytes.byteLength,
        ).toBeGreaterThan(0);
      } else {
        expect((await probeVideoCaptions(sourceUrl, dataDir, options)).status).toBe('discovered');
      }
      const calls = runner.mock.calls.filter(([binary]) => binary === '/fake/yt-dlp');
      expect(calls).toHaveLength(2);
      expect(calls[1]![1]).toEqual(calls[0]![1]);
      expect(calls[1]![2]).toBeGreaterThan(0);
      expect(calls[1]![2]).toBeLessThanOrEqual(9000);
      expect(calls[1]![4]).toEqual(calls[0]![4]);
    },
  );

  it('stops after one retry and explains the failure without the misleading update instruction', async () => {
    const dataDir = await makeDirectory();
    const runner = vi.fn<VideoCommandRunner>().mockRejectedValue(noFormats);
    const failure = await probeVideoCaptions(sourceUrl, dataDir, {
      binaryPath: '/fake/yt-dlp',
      runner,
      lookupAll: publicLookup,
    }).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('已自动重试 1 次');
    expect((failure as Error).message).toContain('No video formats found');
    expect((failure as Error).message).not.toContain('yt-dlp -U');
    expect((failure as Error).cause).toBe(noFormats);
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['https://www.youtube.com/watch?v=fixture', noFormats],
    [sourceUrl, new Error('This video is only available to registered users')],
    [sourceUrl, new Error('Video import tool timed out.')],
  ])('does not retry unrelated failures: %s / %s', async (url, error) => {
    const dataDir = await makeDirectory();
    const runner = vi.fn<VideoCommandRunner>().mockRejectedValue(error);
    await expect(
      probeVideoCaptions(url, dataDir, {
        binaryPath: '/fake/yt-dlp',
        runner,
        lookupAll: publicLookup,
      }),
    ).rejects.toBe(error);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('preserves a different error returned by the retry', async () => {
    const dataDir = await makeDirectory();
    const blocked = new Error('Video is unavailable');
    const runner = vi
      .fn<VideoCommandRunner>()
      .mockRejectedValueOnce(noFormats)
      .mockRejectedValueOnce(blocked);
    await expect(
      probeVideoCaptions(sourceUrl, dataDir, {
        binaryPath: '/fake/yt-dlp',
        runner,
        lookupAll: publicLookup,
      }),
    ).rejects.toBe(blocked);
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it('does not start a retry when the remaining budget cannot cover the pause', async () => {
    const dataDir = await makeDirectory();
    const runner = vi.fn<VideoCommandRunner>().mockRejectedValue(noFormats);
    await expect(
      probeVideoCaptions(sourceUrl, dataDir, {
        binaryPath: '/fake/yt-dlp',
        runner,
        lookupAll: publicLookup,
        timeoutMs: 500,
      }),
    ).rejects.toThrow('未自动重试');
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('cancels during the retry pause without starting another extraction', async () => {
    const dataDir = await makeDirectory();
    const controller = new AbortController();
    let abortTimer: ReturnType<typeof setTimeout> | undefined;
    const runner = vi.fn<VideoCommandRunner>(async () => {
      abortTimer = setTimeout(() => controller.abort(), 20);
      throw noFormats;
    });
    try {
      await expect(
        probeVideoCaptions(sourceUrl, dataDir, {
          binaryPath: '/fake/yt-dlp',
          runner,
          lookupAll: publicLookup,
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(runner).toHaveBeenCalledTimes(1);
    } finally {
      clearTimeout(abortTimer);
    }
  });
});

it('downloads a <=720p picture stream and rejects a private video target', async () => {
  const dataDir = await makeDirectory();
  const info = metadata({
    formats: [
      {
        url: 'https://cdn.example.test/1080.mp4',
        vcodec: 'h264',
        acodec: 'none',
        height: 1080,
        ext: 'mp4',
        protocol: 'https',
      },
      {
        url: 'https://cdn.example.test/720.mp4',
        vcodec: 'h264',
        acodec: 'none',
        height: 720,
        ext: 'mp4',
        protocol: 'https',
      },
    ],
  });
  const fetcher = vi.fn(
    async () => new Response(Buffer.from('picture'), { headers: { 'content-type': 'video/mp4' } }),
  ) as unknown as typeof fetch;
  const result = await downloadVideoPicture('https://www.youtube.com/watch?v=fixture', dataDir, {
    binaryPath: '/fake/yt-dlp',
    runner: fakeRunner(info),
    lookupAll: publicLookup,
    fetcher,
  });
  expect(result.bytes).toEqual(new Uint8Array(Buffer.from('picture')));
  expect(String(vi.mocked(fetcher).mock.calls[0]![0])).toContain('/720.mp4');
  const invalid = metadata({
    formats: [
      {
        url: 'https://private.example.test/video.mp4',
        vcodec: 'h264',
        acodec: 'none',
        height: 720,
        ext: 'mp4',
        protocol: 'https',
      },
    ],
  });
  await expect(
    downloadVideoPicture('https://www.youtube.com/watch?v=fixture', dataDir, {
      binaryPath: '/fake/yt-dlp',
      runner: fakeRunner(invalid),
      lookupAll: publicLookup,
      fetcher,
    }),
  ).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
