import { describe, expect, it, vi } from 'vitest';
import { ProxyAgent } from 'undici';
import {
  assertPublicUrl,
  BritishCouncilPodcastsSourceAdapter,
  EllloSourceAdapter,
  getSourceAdapter,
  safeFetch,
  SafeFetchError,
} from './index.js';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

describe('safeFetch', () => {
  it('requires exact allowed hosts by default and supports explicit wildcard roots', async () => {
    const fetcher = vi.fn(async () => new Response('ok'));
    await expect(
      safeFetch('https://sub.example.test/resource', {
        allowedHosts: ['example.test'],
        lookupAll: publicLookup,
        fetcher,
      }),
    ).rejects.toMatchObject({ kind: 'disallowed_host' });
    expect(fetcher).not.toHaveBeenCalled();

    const result = await safeFetch('https://sub.example.test/resource', {
      allowedHosts: ['*.example.test'],
      lookupAll: publicLookup,
      fetcher,
    });
    expect(new TextDecoder().decode(result.bytes)).toBe('ok');
  });

  it('rejects private DNS answers before connecting', async () => {
    const fetcher = vi.fn(async () => new Response('should not connect'));
    await expect(
      safeFetch('https://allowed.test/resource', {
        allowedHosts: ['allowed.test'],
        lookupAll: async () => [{ address: '10.10.0.4', family: 4 }],
        fetcher,
      }),
    ).rejects.toMatchObject({ kind: 'private_address' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('revalidates redirects and limits response bodies and redirect counts', async () => {
    const redirectFetcher = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://attacker.test/next' } }),
    );
    await expect(
      safeFetch('https://allowed.test/start', {
        allowedHosts: ['allowed.test'],
        lookupAll: publicLookup,
        fetcher: redirectFetcher,
      }),
    ).rejects.toMatchObject({ kind: 'disallowed_host' });
    expect(redirectFetcher).toHaveBeenCalledOnce();

    await expect(
      safeFetch('https://allowed.test/large', {
        allowedHosts: ['allowed.test'],
        lookupAll: publicLookup,
        fetcher: async () => new Response('123456', { headers: { 'content-length': '6' } }),
        maxBytes: 4,
      }),
    ).rejects.toMatchObject({ kind: 'response_too_large' });

    const loop = vi.fn(
      async (input: RequestInfo | URL) =>
        new Response(null, {
          status: 302,
          headers: { location: new URL(String(input)).pathname === '/start' ? '/again' : '/start' },
        }),
    );
    await expect(
      safeFetch('https://allowed.test/start', {
        allowedHosts: ['allowed.test'],
        lookupAll: publicLookup,
        fetcher: loop,
        maxRedirects: 1,
      }),
    ).rejects.toMatchObject({ kind: 'redirect_limit' });
  });

  it('rejects IP literals and non-HTTPS URLs before network access', async () => {
    await expect(
      safeFetch('http://127.0.0.1/admin', { allowedHosts: ['127.0.0.1'] }),
    ).rejects.toMatchObject({ kind: 'invalid_url' });
    await expect(
      safeFetch('https://user:pass@allowed.test/', { allowedHosts: ['allowed.test'] }),
    ).rejects.toMatchObject({ kind: 'invalid_url' });
  });

  it('uses any successful public DoH answer when another resolver or record family fails', async () => {
    const dnsFetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === 'cloudflare-dns.com' && url.searchParams.get('type') === 'A')
        return new Response(
          JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }),
        );
      if (url.hostname === 'cloudflare-dns.com') return new Response(JSON.stringify({ Status: 0 }));
      throw new Error('Resolver unavailable');
    });

    await expect(
      assertPublicUrl('https://doh-fallback.example.test/audio.mp3', {
        lookupAll: async () => [{ address: '198.18.0.123', family: 4 }],
        dnsOverHttpsFetcher: dnsFetcher,
      }),
    ).resolves.toBe('https://doh-fallback.example.test/audio.mp3');
    expect(dnsFetcher).toHaveBeenCalledTimes(4);
  });

  it('accepts successful DNS NODATA answers and rejects private addresses from any resolver', async () => {
    const noDataFetcher = async () => new Response(JSON.stringify({ Status: 0 }));
    await expect(
      assertPublicUrl('https://nodata.example.test/', {
        lookupAll: async () => [{ address: '198.18.0.123', family: 4 }],
        dnsOverHttpsFetcher: noDataFetcher,
      }),
    ).rejects.toMatchObject({ kind: 'network' });

    const mixedFetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === 'cloudflare-dns.com' && url.searchParams.get('type') === 'A')
        return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '10.0.0.4' }] }));
      if (url.hostname === 'cloudflare-dns.com') return new Response(JSON.stringify({ Status: 0 }));
      return new Response(
        JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }),
      );
    });
    await expect(
      assertPublicUrl('https://private-answer.example.test/', {
        lookupAll: async () => [{ address: '198.18.0.123', family: 4 }],
        dnsOverHttpsFetcher: mixedFetcher,
      }),
    ).rejects.toMatchObject({ kind: 'private_address' });
  });

  it('keeps non-default HTTPS ports blocked unless a caller explicitly allows one', async () => {
    const fetcher = vi.fn(async () => new Response('audio'));
    await expect(
      safeFetch('https://media.example.test:8082/audio.m4a', {
        allowedHosts: ['media.example.test'],
        lookupAll: publicLookup,
        fetcher,
      }),
    ).rejects.toMatchObject({ kind: 'invalid_url' });

    const result = await safeFetch('https://media.example.test:8082/audio.m4a', {
      allowedHosts: ['media.example.test'],
      allowedPorts: ['8082'],
      lookupAll: publicLookup,
      fetcher,
    });
    expect(new TextDecoder().decode(result.bytes)).toBe('audio');
  });

  it('uses the configured proxy dispatcher for public DNS checks before the proxied request', async () => {
    const dispatcher = new ProxyAgent('http://127.0.0.1:1');
    const dnsFetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect((init as RequestInit & { dispatcher?: unknown })?.dispatcher).toBe(dispatcher);
      const url = new URL(String(_input));
      const addresses =
        url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [];
      return new Response(JSON.stringify({ Status: 0, Answer: addresses }));
    });
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect((init as RequestInit & { dispatcher?: unknown })?.dispatcher).toBe(dispatcher);
      return new Response('through proxy');
    });

    try {
      const result = await safeFetch('https://video-cdn-proxy-test.example/audio.webm', {
        allowedHosts: ['video-cdn-proxy-test.example'],
        dispatcher,
        dnsOverHttpsFetcher: dnsFetcher,
        fetcher,
      });
      expect(new TextDecoder().decode(result.bytes)).toBe('through proxy');
      expect(dnsFetcher).toHaveBeenCalledTimes(4);
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      await dispatcher.close();
    }
  });
});

describe('source adapters', () => {
  it('discovers and inspects ELLLO items with a paired transcript selector and main lesson audio', async () => {
    const pageUrl = 'https://www.elllo.org/english/Mixers/T123-Learning.htm';
    const listingUrl = 'https://www.elllo.org/english/Mixer.htm';
    const pages = new Map([
      [
        listingUrl,
        '<html><body><div class="mobilelist"><div class="floatleft"><a href="Mixers/T123-Learning.htm"><img alt="Mixer 117 Wrong Genre"></a></div><span class="titlebox">Mixer 123 <a href="Mixers/T123-Learning.htm">Learning English</a><br>Listen to a short conversation.</span></div></body></html>',
      ],
      [
        pageUrl,
        '<html><head><title>ELLLO mixer 123 Learning</title></head><body><div id="maintext"><p>We learn better when we listen to a complete dialogue together.</p></div><a href="../../Audio/AMXR/123-mixer.mp3">Main Audio</a><a href="../../vocab/example.mp3">Vocabulary audio</a></body></html>',
      ],
    ]);
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const page = pages.get(String(input));
      return page
        ? new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } })
        : new Response('mp3', { headers: { 'content-type': 'audio/mpeg' } });
    });
    const adapter = new EllloSourceAdapter({ fetcher, lookupAll: publicLookup });
    const found = await adapter.discover({ query: 'learning' });
    expect(found.items[0]).toMatchObject({
      id: pageUrl,
      sourceItemId: pageUrl,
      title: 'Mixer 123 Learning English',
      summary: 'Listen to a short conversation.',
    });
    const item = await adapter.import(pageUrl);
    expect(item).toMatchObject({
      sourceId: 'elllo',
      audioUrl: 'https://www.elllo.org/Audio/AMXR/123-mixer.mp3',
      documentResource: { url: pageUrl, format: 'html', contentSelector: '#maintext' },
    });
    expect(item.audioMimeType).toBe('audio/mpeg');
  });

  it('uses the Talks full text even without a dedicated transcript class', async () => {
    const adapter = new EllloSourceAdapter({
      lookupAll: publicLookup,
      fetcher: async () =>
        new Response(
          `
          <h1>A short walk</h1>
          <audio><source src="https://elllo.org/Audio/TLK/story.mp3"></audio>
          <div class="tabcontents">
            <div id="view1"><div class="spacer"><div class="render">
              <p>My brother and I walked around the lake this morning.</p>
            </div></div></div>
            <div id="view2"><div class="sidequiz">This is the quiz.</div></div>
          </div>`,
          { headers: { 'content-type': 'text/html' } },
        ),
    });
    const item = await adapter.import('https://www.elllo.org/english/talks/short-walk.htm');
    expect(item.audioUrl).toBe('https://elllo.org/Audio/TLK/story.mp3');
    expect(item.documentResource.contentSelector).toBe('.tabcontents > #view1 > .spacer > .render');
  });

  it('discovers and inspects British Council podcast pages with the paired PDF transcript', async () => {
    const listingUrl =
      'https://learnenglish.britishcouncil.org/free-resources/general/audio-series/podcasts/s4';
    const episodeUrl = `${listingUrl}/episode-03`;
    const page =
      '<html><head><title>Episode 03 | LearnEnglish</title></head><body><h1>Episode 03</h1><audio src="/sites/podcasts/files/elementary-podcast-s04-e03.mp3"></audio><a href="/sites/podcasts/files/episode-03-transcript.pdf">Download Transcript (499KB)</a><p>A2 Pre-intermediate</p></body></html>';
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === listingUrl)
        return new Response(
          `<div class="layout__region--content"><h3>Episode 03: Red buses</h3><div><a href="${episodeUrl}"><img alt="Series 4 episode 3"></a></div><p>Short episode description</p></div>`,
          {
            headers: { 'content-type': 'text/html' },
          },
        );
      if (url === episodeUrl)
        return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('asset');
    });
    const adapter = new BritishCouncilPodcastsSourceAdapter({ fetcher, lookupAll: publicLookup });
    const found = await adapter.discover({ series: 's4' });
    expect(found.items[0]).toMatchObject({
      sourceItemId: episodeUrl,
      title: 'Episode 03: Red buses',
      summary: 'Short episode description',
    });
    const item = await adapter.import(episodeUrl);
    expect(item).toMatchObject({
      sourceId: 'british_council_podcasts',
      audioUrl:
        'https://learnenglish.britishcouncil.org/sites/podcasts/files/elementary-podcast-s04-e03.mp3',
      documentResource: {
        format: 'pdf',
        mimeType: 'application/pdf',
        filename: 'episode-03-transcript.pdf',
      },
    });
    expect(item.metadata.difficulty).toBe('A2');
  });

  it('exposes only supported source adapters', () => {
    expect(getSourceAdapter('elllo').id).toBe('elllo');
    expect(getSourceAdapter('british_council_podcasts').id).toBe('british_council_podcasts');
    expect(() => getSourceAdapter('arbitrary-url')).toThrow(RangeError);
  });
});
