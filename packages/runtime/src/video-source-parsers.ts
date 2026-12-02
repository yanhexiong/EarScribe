export type VideoSourceParserId = 'youtube' | 'bilibili' | 'generic';

export interface VideoMetadataCommandInput {
  sourceUrl: string;
  language: string;
}

/** A replaceable host adapter; media retrieval and conversion remain in the shared pipeline. */
export interface VideoSourceParser {
  readonly id: VideoSourceParserId;
  matches(source: URL): boolean;
  metadataArguments(input: VideoMetadataCommandInput): readonly string[];
  allowedResourcePorts(resource: URL): readonly string[];
}

function hostMatches(hostname: string, roots: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/u, '');
  return roots.some((root) => host === root || host.endsWith(`.${root}`));
}

function ytDlpMetadataArguments({ sourceUrl, language }: VideoMetadataCommandInput): string[] {
  const subtitleLanguages = [language, `${language}.*`, `ai-${language}`, `ai-${language}.*`].join(
    ',',
  );
  return [
    '--ignore-config',
    '--no-config-locations',
    '--no-plugin-dirs',
    '--no-cache-dir',
    '--no-playlist',
    '--no-progress',
    '--js-runtimes',
    `node:${process.execPath}`,
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs',
    subtitleLanguages,
    '--simulate',
    '--format',
    'bestaudio/best',
    '--dump-single-json',
    '--skip-download',
    sourceUrl,
  ];
}

function createYtDlpParser(
  id: VideoSourceParserId,
  sourceHosts: readonly string[],
  resourcePorts: (resource: URL) => readonly string[] = () => [],
): VideoSourceParser {
  return {
    id,
    matches: (source) => hostMatches(source.hostname, sourceHosts),
    metadataArguments: ytDlpMetadataArguments,
    allowedResourcePorts: resourcePorts,
  };
}

function bilibiliResourcePorts(resource: URL): readonly string[] {
  if (
    resource.protocol === 'https:' &&
    !resource.username &&
    !resource.password &&
    resource.port === '8082' &&
    hostMatches(resource.hostname, ['bilivideo.cn', 'bilivideo.com'])
  )
    return ['8082'];
  return [];
}

export const youtubeVideoParser = createYtDlpParser('youtube', [
  'youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
]);

export const bilibiliVideoParser = createYtDlpParser(
  'bilibili',
  ['bilibili.com', 'bilibili.tv', 'b23.tv'],
  bilibiliResourcePorts,
);

export const genericVideoParser = createYtDlpParser('generic', []);

export const defaultVideoSourceParsers: readonly VideoSourceParser[] = [
  youtubeVideoParser,
  bilibiliVideoParser,
];

/** Selects a platform adapter while keeping yt-dlp as the shared open-source extractor. */
export function selectVideoSourceParser(
  inputUrl: string,
  parsers: readonly VideoSourceParser[] = defaultVideoSourceParsers,
): VideoSourceParser {
  const source = new URL(inputUrl);
  return parsers.find((parser) => parser.matches(source)) ?? genericVideoParser;
}
