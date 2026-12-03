import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  compareVersions,
  manifestSchema,
  pointerSchema,
  releaseAsset,
  releaseVersion,
  RELEASE_REPO,
  type UpdateEdition,
  type UpdatePointer,
  type ReleaseManifest,
} from '@listening/contracts';
import { createDownloadFetch, readNetworkProxySettings } from './network-proxy.js';

export class UpdateFailure extends Error {
  constructor(
    readonly code: 'network' | 'integrity' | 'rate-limit' | 'storage' | 'busy',
    readonly retryAt = 0,
  ) {
    super(code);
  }
}
export type UpdateTransport = (
  url: string,
  init: RequestInit,
  mirror?: string | null,
) => Promise<Response>;
export function validateUpdateHop(url: URL, hop: number, initial: URL, mirror?: string | null) {
  const official =
    initial.hostname === 'raw.githubusercontent.com' ||
    initial.hostname === 'api.github.com' ||
    initial.hostname === 'github.com';
  const cdn = ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'];
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !(
      (url.href === initial.href && (official || (mirror && url.origin === mirror))) ||
      (hop > 0 &&
        (cdn.includes(url.hostname) ||
          (url.hostname === 'github.com' &&
            url.pathname.startsWith('/' + RELEASE_REPO + '/releases/download/'))))
    )
  )
    throw new UpdateFailure('integrity');
}
export function updateTransport(dir: string) {
  return (url: string, mirror?: string | null) =>
    createDownloadFetch(readNetworkProxySettings(dir), {
      validateHop: (next, hop) => validateUpdateHop(next, hop, new URL(url), mirror),
    });
}
export interface FeedCache {
  [url: string]: { etag: string; text: string };
}
export interface Discovery {
  pointer: UpdatePointer | null;
  manifest: ReleaseManifest | null;
  legacy?: {
    tag: string;
    version: string;
    publishedAt: string;
    notesMarkdown: string;
    channel: 'stable' | 'preview';
  };
}
const apiRelease = z.object({
  tag_name: z.string(),
  prerelease: z.boolean(),
  draft: z.boolean(),
  published_at: z.string().nullable(),
  body: z.string().nullable(),
  assets: z.array(z.object({ name: z.string(), digest: z.string().nullish() })),
});
export async function limitedBody(response: Response, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  if (!response.body) throw new UpdateFailure('network');
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new UpdateFailure('integrity');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function discover(
  edition: UpdateEdition,
  preview: boolean,
  fetch: UpdateTransport,
  cache: FeedCache,
  now: number,
): Promise<Discovery | null> {
  async function get(url: string, limit = 256 * 1024) {
    const cached = cache[url];
    const r = await fetch(url, {
      signal: AbortSignal.timeout(20_000),
      headers: cached ? { 'If-None-Match': cached.etag } : {},
    });
    if (r.status === 304 && cached) return cached.text;
    if (r.status === 404) {
      await r.body?.cancel();
      return null;
    }
    if (!r.ok) {
      await r.body?.cancel();
      if (r.status === 429 || r.status === 403) {
        const retry = r.headers.get('retry-after');
        const reset = Number(r.headers.get('x-ratelimit-reset')) * 1000;
        const wait = retry
          ? /^\d+$/.test(retry)
            ? now + Number(retry) * 1000
            : Date.parse(retry)
          : 0;
        throw new UpdateFailure('rate-limit', Math.max(now + 60000, wait || 0, reset || 0));
      }
      throw new UpdateFailure('network');
    }
    const txt = await limitedBody(r, limit);
    const etag = r.headers.get('etag');
    if (etag) cache[url] = { etag, text: txt };
    return txt;
  }
  async function manifest(p: UpdatePointer) {
    const raw = await get(releaseAsset(p.tag, 'latest.json'));
    if (!raw || createHash('sha256').update(raw).digest('hex') !== p.manifestSha256)
      throw new UpdateFailure('integrity');
    const m = manifestSchema.parse(JSON.parse(raw));
    if (m.tag !== p.tag || m.edition !== edition || m.channel !== p.channel)
      throw new UpdateFailure('integrity');
    return { pointer: p, manifest: m };
  }
  async function fallback(): Promise<Discovery | null> {
    const prefix = edition === 'web' ? 'web-v' : 'v';
    const items = [];
    for (let page = 1; page <= 3; page++) {
      const raw = await get(
        'https://api.github.com/repos/' + RELEASE_REPO + '/releases?per_page=30&page=' + page,
        2 * 1024 * 1024,
      );
      const list = z.array(apiRelease).parse(JSON.parse(raw ?? '[]'));
      items.push(...list);
      if (list.length < 30) break;
    }
    const valid = items
      .flatMap((r) => {
        if (r.draft || !r.tag_name.startsWith(prefix) || !r.published_at) return [];
        const v = releaseVersion.safeParse(r.tag_name.slice(prefix.length));
        if (!v.success) return [];
        const pre = v.data.split('+')[0].includes('-');
        if (pre !== r.prerelease || (pre && !preview)) return [];
        return [{ r, version: v.data }];
      })
      .sort((a, b) => compareVersions(b.version, a.version));
    const best = valid[0];
    if (!best) return null;
    const { r, version } = best;
    const channel = r.prerelease ? 'preview' : 'stable';
    const publishedAt = r.published_at!;
    const entry = r.assets.find((a) => a.name === 'latest.json');
    if (!entry)
      return {
        pointer: null,
        manifest: null,
        legacy: {
          tag: r.tag_name,
          version,
          channel,
          publishedAt,
          notesMarkdown: (r.body ?? '').slice(0, 65536),
        },
      } as Discovery;
    return manifest(
      pointerSchema.parse({
        schemaVersion: 1,
        edition,
        channel,
        version,
        tag: r.tag_name,
        publishedAt,
        manifestSha256: entry.digest?.replace(/^sha256:/, ''),
      }),
    );
  }
  const found: UpdatePointer[] = [];
  let incomplete = false;
  for (const channel of preview ? ['stable', 'preview'] : ['stable']) {
    let raw;
    try {
      raw = await get(
        'https://raw.githubusercontent.com/' +
          RELEASE_REPO +
          '/' +
          edition +
          '/updates/' +
          channel +
          '.json',
      );
    } catch (e) {
      if (e instanceof UpdateFailure && e.code !== 'network') throw e;
      incomplete = true;
      continue;
    }
    if (!raw) {
      incomplete = true;
      continue;
    }
    const p = pointerSchema.parse(JSON.parse(raw));
    if (p.edition !== edition || p.channel !== channel) throw new UpdateFailure('integrity');
    found.push(p);
  }
  const best = found.sort((a, b) => compareVersions(b.version, a.version))[0];
  if (incomplete) {
    const other = await fallback();
    const version = other?.pointer?.version ?? other?.legacy?.version;
    if (version && (!best || compareVersions(version, best.version) > 0)) return other;
  }
  return best ? manifest(best) : null;
}
