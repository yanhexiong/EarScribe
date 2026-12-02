import { load } from 'cheerio';

export interface PodcastEpisode {
  title: string;
  description: string;
  audioUrl: string;
  transcriptUrl?: string;
}

function httpsUrl(value: string | undefined, base: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

export function readPodcastFeed(xml: string, source: string): PodcastEpisode[] | null {
  const $ = load(xml, { xml: true });
  if (!$('rss, feed, RDF').length) return null;
  const episodes: PodcastEpisode[] = [];
  for (const node of $('item, entry').toArray().slice(0, 200)) {
    const item = $(node);
    const enclosure = item
      .children('enclosure, link[rel="enclosure"]')
      .toArray()
      .find((entry) => {
        const media = $(entry);
        const type = media.attr('type');
        return !type || /^(?:audio\/|video\/(?:mp4|webm))/iu.test(type);
      });
    if (!enclosure) continue;
    const audioUrl = httpsUrl($(enclosure).attr('url') ?? $(enclosure).attr('href'), source);
    if (!audioUrl) continue;
    const transcript = item
      .children()
      .toArray()
      .find((entry) => entry.tagName.toLowerCase().endsWith(':transcript'));
    const transcriptUrl = httpsUrl(transcript ? $(transcript).attr('url') : undefined, source);
    const title = item.children('title').first().text().trim().slice(0, 300);
    const description = load(item.children('description, summary').first().text()).text().trim();
    episodes.push({ title, description, audioUrl, ...(transcriptUrl ? { transcriptUrl } : {}) });
  }
  return episodes;
}
