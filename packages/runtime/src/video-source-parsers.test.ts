import { describe, expect, it } from 'vitest';
import {
  bilibiliVideoParser,
  selectVideoSourceParser,
  youtubeVideoParser,
} from './video-source-parsers.js';

describe('video source parser adapters', () => {
  it('selects independent YouTube and Bilibili adapters by host', () => {
    expect(selectVideoSourceParser('https://www.youtube.com/watch?v=abc').id).toBe('youtube');
    expect(selectVideoSourceParser('https://youtu.be/abc').id).toBe('youtube');
    expect(selectVideoSourceParser('https://www.bilibili.com/video/BV1AqaE6kES6/').id).toBe(
      'bilibili',
    );
    expect(selectVideoSourceParser('https://b23.tv/abc').id).toBe('bilibili');
    expect(selectVideoSourceParser('https://video.example.test/watch/1').id).toBe('generic');
  });

  it('allows Bilibili CDN 8082 only for trusted bilivideo HTTPS subdomains', () => {
    expect(
      bilibiliVideoParser.allowedResourcePorts(new URL('https://mcdn.bilivideo.cn:8082/audio.m4a')),
    ).toEqual(['8082']);
    expect(
      bilibiliVideoParser.allowedResourcePorts(new URL('https://mcdn.bilivideo.cn:8083/audio.m4a')),
    ).toEqual([]);
    expect(
      bilibiliVideoParser.allowedResourcePorts(new URL('https://cdn.attacker.test:8082/audio.m4a')),
    ).toEqual([]);
    expect(
      youtubeVideoParser.allowedResourcePorts(new URL('https://cdn.youtube.com:8082/audio.m4a')),
    ).toEqual([]);
  });

  it('shares isolated yt-dlp metadata arguments and keeps the supplied source URL', () => {
    const args = bilibiliVideoParser.metadataArguments({
      sourceUrl: 'https://www.bilibili.com/video/BV1AqaE6kES6/',
      language: 'en',
    });
    expect(args).toEqual(
      expect.arrayContaining([
        '--ignore-config',
        '--no-playlist',
        '--js-runtimes',
        `node:${process.execPath}`,
        '--sub-langs',
        'en,en.*,ai-en,ai-en.*',
        'https://www.bilibili.com/video/BV1AqaE6kES6/',
      ]),
    );
    expect(args).not.toContain('--no-warnings');
  });
});
