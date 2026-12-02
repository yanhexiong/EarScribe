import { createDefaultTextParser } from '@listening/materials';
import { describe, expect, it, vi } from 'vitest';
import {
  builtInSourceProfiles,
  ConfiguredSourceAdapter,
  createWebPageParser,
  SafeFetchError,
  WebSourceProfileSchema,
  type WebSourceProfile,
} from './index.js';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

function fixtureProfile(
  options: {
    revision?: number;
    titleSelector?: string;
    transcriptSelector?: string;
  } = {},
): WebSourceProfile {
  return WebSourceProfileSchema.parse({
    schemaVersion: 1,
    id: 'unrelated_fixture_site',
    revision: options.revision ?? 1,
    title: 'Fixture Courses',
    description: 'A synthetic course site for testing source rules.',
    baseUrl: 'https://reader.example.test',
    allowedHosts: ['reader.example.test'],
    itemPathPattern: '^/lesson/[a-z0-9-]+$',
    listings: { catalog: 'https://reader.example.test/catalog' },
    defaultListing: 'catalog',
    listing: {
      linkSelector: '.catalog-card a[href]',
      containerSelector: '.catalog-card',
      title: [{ selector: '.card-title' }],
      summary: [{ selector: '.card-summary' }],
      pagination: 'slice',
    },
    lesson: {
      title: [{ selector: options.titleSelector ?? '.lesson-heading-v1' }],
      summary: [{ selector: '.lesson-summary' }],
      difficulty: [{ selector: '.difficulty' }],
      audio: [
        {
          selector: 'a.audio-download',
          attribute: 'href',
          kind: 'direct',
          allowedHosts: ['media.example.test'],
          pathPattern: '\\.mp3$',
        },
      ],
      transcript: {
        kind: 'inline',
        selectors: [options.transcriptSelector ?? '#lesson-copy-v1'],
        excludeSelectors: ['.quiz'],
        minCharacters: 20,
      },
    },
  });
}

function fakePageFetcher(pages: Map<string, string>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const body = pages.get(String(input));
    return new Response(body ?? 'not found', {
      status: body ? 200 : 404,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  });
}

const fixtureListing =
  '<main><article class="catalog-card"><a href="/lesson/new-layout"><span class="card-title">A fresh layout</span></a><p class="card-summary">A synthetic listening course.</p></article></main>';

const fixtureLesson = (headingClass = 'lesson-heading-v1', transcriptId = 'lesson-copy-v1') =>
  `<main><h1 class="${headingClass}">A fresh layout</h1><p class="lesson-summary">A short synthetic description.</p><p class="difficulty">A2</p><a class="audio-download" href="https://media.example.test/audio/new-layout.mp3">Download audio</a><section id="${transcriptId}"><p>One complete synthetic sentence for practicing English.</p></section><div class="quiz"><p>Quiz content should stay out of the transcript.</p></div></main>`;

const t150Url = 'https://www.elllo.org/english/Mixer126/T150-Badhabit.htm';
const t150TrackUrl = 'https://api.soundcloud.com/tracks/246481258';
const ellloProfile = () => builtInSourceProfiles.find((profile) => profile.id === 'elllo')!;

function syntheticEllloPage(iframeUrl = t150TrackUrl): string {
  const speakers = [
    ['Warren / Canada', 'I try to keep the kitchen clean.'],
    ['Gareth / England', 'I procrastinate when I have work to do.'],
    ['Katia / Mexico', 'I sometimes judge people too quickly.'],
    ['Matt / United States', 'I do not care much for cleaning.'],
    ['Sarah / England', 'I sometimes buy things just for the sake of it.'],
    ['Tim / United States', 'I take naps when I am even the slightest bit tired.'],
  ];
  const turns = speakers
    .map(([speaker, line]) => `<p><strong>${speaker}</strong><br />${line}</p>`)
    .join('');
  const soundCloudPlayer = `https://w.soundcloud.com/player/?url=${encodeURIComponent(iframeUrl)}&color=ff5500`;
  return `<html><head><title>ELLLO lesson</title></head><body><h1>Do you have any bad habits?</h1><div class="lesson2blurb">Six people discuss habits.</div><iframe src="${soundCloudPlayer}"></iframe><div id="transcript" class="transcript">${turns}</div><div id="view2"><div class="notes_box"><audio><source src="https://elllo.org/ANA/AN/M101A/M150-A1-put-off.mp3" type="audio/mpeg"></audio><p>Vocabulary note about put off.</p></div></div><div id="view3" class="quiz"><p>Answer this synthetic quiz question.</p></div><div class="relatedvideo"><p>Unrelated video description.</p></div></body></html>`;
}

describe('Cheerio web page parser and JSON source profiles', () => {
  it('discovers and inspects an unrelated site using profile selectors only', async () => {
    const listingUrl = 'https://reader.example.test/catalog';
    const lessonUrl = 'https://reader.example.test/lesson/new-layout';
    const fetcher = fakePageFetcher(
      new Map([
        [listingUrl, fixtureListing],
        [lessonUrl, fixtureLesson()],
      ]),
    );
    const adapter = new ConfiguredSourceAdapter(fixtureProfile(), {
      fetcher,
      lookupAll: publicLookup,
    });

    const page = await adapter.discover({ query: 'fresh layout' });
    expect(page.items).toMatchObject([
      {
        sourceId: 'unrelated_fixture_site',
        sourceItemId: lessonUrl,
        title: 'A fresh layout',
        summary: 'A synthetic listening course.',
      },
    ]);
    const lesson = await adapter.inspect(lessonUrl);
    expect(lesson).toMatchObject({
      title: 'A fresh layout',
      audioUrl: 'https://media.example.test/audio/new-layout.mp3',
      audioKind: 'direct',
      transcriptUrl: lessonUrl,
      metadata: { profileId: 'unrelated_fixture_site', profileRevision: 1 },
    });
  });

  it('repairs renamed page markup by updating profile selectors only', () => {
    const parser = createWebPageParser();
    const html = fixtureLesson('lesson-heading-v2', 'lesson-copy-v2');
    const url = 'https://reader.example.test/lesson/new-layout';

    expect(() => parser.parseLesson({ html, url, profile: fixtureProfile() })).toThrow(
      SafeFetchError,
    );

    const updatedProfile = fixtureProfile({
      revision: 2,
      titleSelector: '.lesson-heading-v2',
      transcriptSelector: '#lesson-copy-v2',
    });
    expect(parser.parseLesson({ html, url, profile: updatedProfile })).toMatchObject({
      title: 'A fresh layout',
      transcript: {
        contentSelector: '#lesson-copy-v2',
        format: 'html',
      },
      evidence: { profileId: 'unrelated_fixture_site', profileRevision: 2 },
    });
  });

  it('reports invalid profile configuration instead of accepting malformed rules', () => {
    const profile = fixtureProfile();
    const parsed = WebSourceProfileSchema.safeParse({
      ...profile,
      lesson: {
        ...profile.lesson,
        audio: [{ selector: 'audio[src]', pathPattern: '(' }],
      },
    });

    expect(parsed.success).toBe(false);
  });

  it('selects the ELLLO embedded main track and parses six clean speaker turns', async () => {
    const profile = ellloProfile();
    const html = syntheticEllloPage();
    const fetcher = fakePageFetcher(new Map([[t150Url, html]]));
    const adapter = new ConfiguredSourceAdapter(profile, { fetcher, lookupAll: publicLookup });
    const imported = await adapter.import(t150Url);

    expect(imported).toMatchObject({
      audioUrl: t150TrackUrl,
      audioKind: 'extractor',
      documentResource: {
        url: t150Url,
        format: 'html',
        contentSelector: '#transcript',
        contentExcludeSelectors: expect.arrayContaining(['#view2', '#view3', '.relatedvideo']),
      },
    });

    const parsed = await createDefaultTextParser().parse({
      format: 'html',
      sourceUrl: t150Url,
      contentSelector: imported.documentResource.contentSelector,
      contentExcludeSelectors: imported.documentResource.contentExcludeSelectors,
      content: html,
    });
    expect(parsed.segments).toHaveLength(6);
    expect(parsed.segments[0]?.text).toBe('Warren / Canada\nI try to keep the kitchen clean.');
    expect(parsed.text).not.toContain('Vocabulary note');
    expect(parsed.text).not.toContain('quiz question');
    expect(parsed.text).not.toContain('Unrelated video');
  });

  it('keeps the old maintext and direct-audio template working', () => {
    const parser = createWebPageParser();
    const html =
      '<html><body><div id="maintext"><p>This is a synthetic legacy transcript with enough content.</p></div><a href="https://www.elllo.org/Audio/AMXR/099-main.mp3">Downloadable audio MP3</a></body></html>';
    const parsed = parser.parseLesson({
      html,
      url: 'https://www.elllo.org/english/Mixers/T099-Legacy.htm',
      profile: ellloProfile(),
    });

    expect(parsed).toMatchObject({
      audio: { url: 'https://www.elllo.org/Audio/AMXR/099-main.mp3', kind: 'direct' },
      transcript: { contentSelector: '#maintext' },
    });
  });

  it('skips blank maintext before valid transcript and rejects notes-only or attacker media', () => {
    const parser = createWebPageParser();
    const originalProfile = ellloProfile();
    const originalTranscript = originalProfile.lesson.transcript;
    const reorderedProfile = WebSourceProfileSchema.parse({
      ...originalProfile,
      revision: originalProfile.revision + 1,
      lesson: {
        ...originalProfile.lesson,
        transcript: {
          kind: 'inline',
          selectors: ['#maintext', '#transcript'],
          excludeSelectors:
            originalTranscript.kind === 'inline' ? originalTranscript.excludeSelectors : [],
          minCharacters: 20,
        },
      },
    });
    const blankMaintextHtml = syntheticEllloPage().replace(
      '<div id="transcript" class="transcript">',
      '<div id="maintext"></div><div id="transcript" class="transcript">',
    );
    const parsed = parser.parseLesson({
      html: blankMaintextHtml,
      url: t150Url,
      profile: reorderedProfile,
    });
    expect(parsed.transcript.contentSelector).toBe('#transcript');

    const notesOnlyHtml =
      '<div id="transcript"><p>A valid synthetic transcript sentence.</p></div><div id="view2"><div class="notes_box"><audio src="https://elllo.org/Audio/AMXR/not-main.mp3"></audio></div></div>';
    expect(() =>
      parser.parseLesson({ html: notesOnlyHtml, url: t150Url, profile: ellloProfile() }),
    ).toThrow(SafeFetchError);

    expect(() =>
      parser.parseLesson({
        html: syntheticEllloPage('https://attacker.example/tracks/246481258'),
        url: t150Url,
        profile: ellloProfile(),
      }),
    ).toThrow(SafeFetchError);
  });
});
