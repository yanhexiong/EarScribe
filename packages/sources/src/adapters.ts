import ellloRules from '../rules/elllo.json';
import britishCouncilRules from '../rules/british_council_podcasts.json';
import { safeFetchText } from './safe-fetch.js';
import { createOfficialExamSourceAdapters } from './official-exams.js';
import {
  SafeFetchError,
  type SafeFetchOptions,
  type SourceAdapter,
  type SourceDetail,
  type SourceFilters,
  type SourceImport,
  type SourcePage,
} from './types.js';
import { createWebPageParser, ruleUrl, type WebPageParserPort } from './web-page-parser.js';
import { WebSourceProfileSchema, type WebSourceProfile } from './web-rules.js';
export type SafeFetchOverrides = Pick<SafeFetchOptions, 'fetcher' | 'lookupAll' | 'timeoutMs'>;
export const builtInSourceProfiles: WebSourceProfile[] = [ellloRules, britishCouncilRules].map(
  (profile) => WebSourceProfileSchema.parse(profile),
);
const mimeFor = (url: string) => {
  const extension = new URL(url).pathname.split('.').at(-1)?.toLowerCase();
  return (
    (
      {
        mp3: 'audio/mpeg',
        m4a: 'audio/mp4',
        mp4: 'audio/mp4',
        ogg: 'audio/ogg',
        wav: 'audio/wav',
        webm: 'audio/webm',
      } as Record<string, string>
    )[extension ?? ''] ?? null
  );
};

/** A source is a validated rule profile composed with the common page parser. */
export class ConfiguredSourceAdapter implements SourceAdapter {
  readonly profile: WebSourceProfile;
  readonly id: string;
  constructor(
    profile: WebSourceProfile,
    private readonly fetchOverrides: SafeFetchOverrides = {},
    private readonly parser: WebPageParserPort = createWebPageParser(),
  ) {
    this.profile = WebSourceProfileSchema.parse(profile);
    this.id = this.profile.id;
  }
  private async getPage(url: string, signal?: AbortSignal) {
    const result = await safeFetchText(url, {
      allowedHosts: this.profile.allowedHosts,
      maxBytes: 8 * 1024 * 1024,
      signal,
      ...this.fetchOverrides,
    });
    if (!result.response.contentType?.includes('html'))
      throw new SafeFetchError('http_status', this.profile.title + '：来源页面没有返回 HTML');
    return { html: result.text, url: result.response.url };
  }
  async discover(
    filters: SourceFilters = {},
    cursor: string | null = null,
    signal?: AbortSignal,
  ): Promise<SourcePage> {
    const key = (filters.category ?? filters.series ?? this.profile.defaultListing).toLowerCase();
    const listing = this.profile.listings[key];
    if (!listing) throw new SafeFetchError('invalid_url', '来源规则没有配置此目录：' + key);
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 50);
    const parsedCursor = Number(cursor ?? 0);
    const position = Number.isSafeInteger(parsedCursor) && parsedCursor >= 0 ? parsedCursor : 0;
    const url = new URL(listing);
    if (this.profile.listing.pagination === 'page' && position > 0)
      url.searchParams.set(this.profile.listing.pageParameter, String(position));
    const page = await this.getPage(url.toString(), signal);
    const parsed = this.parser.parseListing({ ...page, profile: this.profile });
    const query = filters.query?.trim().toLowerCase();
    const all = parsed.items.filter(
      (item) => !query || (item.title + ' ' + (item.summary ?? '')).toLowerCase().includes(query),
    );
    const start = this.profile.listing.pagination === 'slice' ? position : 0;
    const items = all.slice(start, start + limit).map((item) => ({
      sourceId: this.id,
      id: item.url,
      sourceItemId: item.url,
      sourceUrl: item.url,
      title: item.title,
      summary: item.summary,
      difficulty: null,
      durationMs: null,
      metadata: { listing: key, profileId: this.id, profileRevision: this.profile.revision },
    }));
    const nextCursor =
      this.profile.listing.pagination === 'slice'
        ? start + items.length < all.length
          ? String(start + items.length)
          : null
        : parsed.hasNext
          ? String(position + 1)
          : null;
    return { sourceId: this.id, items, nextCursor, refreshedAt: new Date().toISOString() };
  }
  async inspect(sourceItemId: string, signal?: AbortSignal): Promise<SourceDetail> {
    const sourceUrl = ruleUrl(
      sourceItemId,
      this.profile.baseUrl,
      this.profile.allowedHosts,
      this.profile.itemPathPattern,
    );
    if (!sourceUrl)
      throw new SafeFetchError('disallowed_host', '来源链接不在当前规则允许的课程范围内');
    const page = await this.getPage(sourceUrl, signal);
    const parsed = this.parser.parseLesson({ ...page, profile: this.profile });
    return {
      sourceId: this.id,
      id: page.url,
      sourceItemId: page.url,
      sourceUrl: page.url,
      title: parsed.title,
      summary: parsed.summary,
      difficulty: parsed.difficulty,
      durationMs: null,
      metadata: {
        ...parsed.metadata,
        profileId: this.id,
        profileRevision: this.profile.revision,
        transcriptSelector: parsed.transcript.contentSelector ?? null,
        audioSelection: parsed.audio.selector,
        ...(parsed.difficulty ? { difficulty: parsed.difficulty } : {}),
      },
      audioUrl: parsed.audio.url,
      audioKind: parsed.audio.kind,
      audioMimeType: mimeFor(parsed.audio.url),
      allowedMediaHosts: parsed.audio.allowedHosts,
      allowedDocumentHosts: parsed.transcript.allowedHosts,
      transcriptUrl: parsed.transcript.url,
      transcriptFormat: parsed.transcript.format,
      transcriptMimeType: {
        text: 'text/plain',
        srt: 'application/x-subrip',
        vtt: 'text/vtt',
        ass: 'text/x-ssa',
        html: 'text/html',
        pdf: 'application/pdf',
        epub: 'application/epub+zip',
      }[parsed.transcript.format],
      attribution:
        this.profile.title + '. Refer to the source page for current attribution and reuse terms.',
    };
  }
  async import(sourceItemId: string, signal?: AbortSignal): Promise<SourceImport> {
    const detail = await this.inspect(sourceItemId, signal);
    const transcriptRule = this.profile.lesson.transcript;
    return {
      sourceId: detail.sourceId,
      sourceItemId: detail.sourceItemId,
      title: detail.title,
      sourceUrl: detail.sourceUrl,
      metadata: detail.metadata,
      audioUrl: detail.audioUrl,
      audioKind: detail.audioKind,
      audioMimeType: detail.audioMimeType,
      allowedMediaHosts: detail.allowedMediaHosts,
      allowedDocumentHosts: detail.allowedDocumentHosts,
      documentResource: {
        url: detail.transcriptUrl,
        format: detail.transcriptFormat,
        mimeType: detail.transcriptMimeType,
        filename: decodeURIComponent(
          new URL(detail.transcriptUrl).pathname.split('/').at(-1) ||
            'transcript.' + detail.transcriptFormat,
        ).replace(/[\\/\0\r\n]/g, '_'),
        ...(typeof detail.metadata.transcriptSelector === 'string'
          ? { contentSelector: detail.metadata.transcriptSelector }
          : {}),
        ...(transcriptRule.kind === 'inline'
          ? { contentExcludeSelectors: transcriptRule.excludeSelectors }
          : {}),
      },
      attribution: detail.attribution,
    };
  }
}
// Compatibility names retain the old public API; all parsing uses the shared engine.
export class EllloSourceAdapter extends ConfiguredSourceAdapter {
  constructor(fetchOverrides: SafeFetchOverrides = {}) {
    super(builtInSourceProfiles[0], fetchOverrides);
  }
}
export class BritishCouncilPodcastsSourceAdapter extends ConfiguredSourceAdapter {
  constructor(fetchOverrides: SafeFetchOverrides = {}) {
    super(builtInSourceProfiles[1], fetchOverrides);
  }
}
export function createSourceRegistry(
  options: {
    fetchOverrides?: SafeFetchOverrides;
    profiles?: WebSourceProfile[];
    parser?: WebPageParserPort;
  } = {},
): Map<string, SourceAdapter> {
  const profiles = new Map(builtInSourceProfiles.map((profile) => [profile.id, profile]));
  for (const profile of options.profiles ?? [])
    profiles.set(profile.id, WebSourceProfileSchema.parse(profile));
  const adapters = new Map<string, SourceAdapter>(
    [...profiles.values()].map((profile) => [
      profile.id,
      new ConfiguredSourceAdapter(profile, options.fetchOverrides, options.parser),
    ]),
  );
  for (const adapter of createOfficialExamSourceAdapters(options.fetchOverrides))
    if (!adapters.has(adapter.id)) adapters.set(adapter.id, adapter);
  return adapters;
}
const defaultRegistry = createSourceRegistry();
export function getSourceAdapter(sourceId: string): SourceAdapter {
  const adapter = defaultRegistry.get(sourceId);
  if (!adapter) throw new RangeError('Unsupported source adapter: ' + sourceId);
  return adapter;
}
