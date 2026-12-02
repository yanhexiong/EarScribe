import { expect, it, vi } from 'vitest';
import { createSourceRegistry } from './adapters.js';

const catalogFixtures = new Map([
  [
    'www.ielts.org',
    '<a href="/ielts-listening-computer-delivered-note-completion-transcript.pdf">Sample</a>',
  ],
  ['www.ets.org', '<script>const passage = "listen1-0-2.mp3";</script>'],
]);

const fetcher = vi.fn(
  async (input: RequestInfo | URL) =>
    new Response(catalogFixtures.get(new URL(String(input)).hostname) ?? '', {
      headers: { 'content-type': 'text/html' },
    }),
);

const registry = createSourceRegistry({
  fetchOverrides: { fetcher, lookupAll: async () => [{ address: '93.184.216.34', family: 4 }] },
});

it('discovers the four official IELTS parts and keeps stable public audio and transcript URLs', async () => {
  const source = registry.get('ielts_listening')!;
  const found = await source.discover({ limit: 2 });
  expect(found.items.map((item) => item.metadata.part)).toEqual([1, 2]);
  expect(found.nextCursor).toBe('2');
  const rest = await source.discover({ limit: 2 }, found.nextCursor);
  expect(rest.items.map((item) => item.metadata.style)).toEqual([
    'academic_conversation',
    'academic_monologue',
  ]);
  expect(rest.nextCursor).toBeNull();
  const item = await source.import('note-completion');
  const audioUrl = new URL(item.audioUrl);
  expect(audioUrl.hostname).toBe('ielts.inspera.com');
  expect(audioUrl.searchParams.get('assessmentRunId')).toBe('189696078');
  expect(item.allowedMediaHosts).toContain('dnxu7kn61bgbn.cloudfront.net');
  expect(item.documentResource).toMatchObject({
    format: 'pdf',
    filename: 'ielts-listening-computer-delivered-note-completion-transcript.pdf',
    omitPdfLeadingHeadings: ['Sample Listening Note Completion', 'Tapescript'],
  });
  await expect(source.inspect('https://example.test/anything')).rejects.toMatchObject({
    kind: 'invalid_url',
  });
});

it('selects only the matching ETS passage range and preserves lecture clip order', async () => {
  const source = registry.get('toefl_listening')!;
  const found = await source.discover({ query: 'lecture', series: 'toefl' });
  expect(found.items.map((item) => item.metadata.part)).toEqual([2, 4, 5]);
  const item = await source.import('practice-set-4');
  expect(
    [item.audioUrl, ...(item.additionalAudioUrls ?? [])].map((url) =>
      new URL(url).pathname.split('/').at(-1),
    ),
  ).toEqual(Array.from({ length: 8 }, (_, index) => `listen4-0-${index + 2}.mp3`));
  expect(item.documentResource.pdfPages).toEqual({
    start: 125,
    end: 139,
    omitNumericFooters: true,
  });
});

it('rejects a changed catalog rather than presenting its pinned metadata as refreshed', async () => {
  const changed = createSourceRegistry({
    fetchOverrides: {
      fetcher: async () =>
        new Response('<p>Changed</p>', { headers: { 'content-type': 'text/html' } }),
      lookupAll: async () => [{ address: '93.184.216.34', family: 4 }],
    },
  });
  await expect(changed.get('ielts_listening')!.discover()).rejects.toMatchObject({
    kind: 'http_status',
  });
});
