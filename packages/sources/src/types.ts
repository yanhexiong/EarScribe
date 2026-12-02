export type SourceId = 'elllo' | 'british_council_podcasts' | (string & {});
export type SourceAudioKind = 'direct' | 'extractor';
export type SourceDocumentFormat = 'text' | 'srt' | 'vtt' | 'ass' | 'html' | 'pdf' | 'epub';

export interface SourceFilters {
  query?: string;
  difficulty?: string;
  category?: 'mixers' | 'talks' | 'views';
  series?: string;
  limit?: number;
}

export interface SourceCandidate {
  sourceId: SourceId;
  id: string;
  sourceItemId: string;
  title: string;
  sourceUrl: string;
  summary: string | null;
  difficulty: string | null;
  durationMs: number | null;
  metadata: Record<string, string | number | boolean | null>;
}

export interface SourceDetail extends SourceCandidate {
  audioUrl: string;
  additionalAudioUrls?: string[];
  audioKind?: SourceAudioKind;
  allowedMediaHosts?: string[];
  allowedDocumentHosts?: string[];
  audioMimeType: string | null;
  transcriptUrl: string;
  transcriptFormat: SourceDocumentFormat;
  transcriptMimeType: string;
  attribution: string | null;
}

export interface SourcePage {
  sourceId: SourceId;
  items: SourceCandidate[];
  nextCursor: string | null;
  refreshedAt: string;
}

/** URLs describe bounded source resources; the worker fetches and retains original bytes. */
export interface SourceImport {
  sourceId: SourceId;
  sourceItemId: string;
  title: string;
  sourceUrl: string;
  metadata: Record<string, string | number | boolean | null>;
  audioUrl: string;
  additionalAudioUrls?: string[];
  audioKind?: SourceAudioKind;
  allowedMediaHosts?: string[];
  allowedDocumentHosts?: string[];
  audioMimeType: string | null;
  documentResource: {
    url: string;
    format: SourceDocumentFormat;
    mimeType: string;
    filename: string;
    contentSelector?: string;
    contentExcludeSelectors?: string[];
    pdfPages?: { start: number; end: number; omitNumericFooters?: boolean };
    omitPdfLeadingHeadings?: readonly string[];
  };
  attribution: string | null;
}

export interface SourceAdapter {
  readonly id: SourceId;
  discover(
    filters?: SourceFilters,
    cursor?: string | null,
    signal?: AbortSignal,
  ): Promise<SourcePage>;
  inspect(sourceItemId: string, signal?: AbortSignal): Promise<SourceDetail>;
  import(sourceItemId: string, signal?: AbortSignal): Promise<SourceImport>;
}

export type SafeFetchErrorKind =
  | 'configuration'
  | 'invalid_url'
  | 'disallowed_host'
  | 'private_address'
  | 'redirect_limit'
  | 'response_too_large'
  | 'http_status'
  | 'timeout'
  | 'network';

export class SafeFetchError extends Error {
  readonly kind: SafeFetchErrorKind;
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(
    kind: SafeFetchErrorKind,
    message: string,
    options: { status?: number | null; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'SafeFetchError';
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryable = options.retryable ?? false;
  }
}

export interface SafeFetchResult {
  url: string;
  status: number;
  bytes: Uint8Array;
  contentType: string | null;
  contentLength: number | null;
  etag: string | null;
  lastModified: string | null;
}

export interface SafeFetchOptions {
  allowedHosts: readonly string[];
  /** Additional HTTPS ports for narrowly scoped source adapters. */
  allowedPorts?: readonly string[];
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  maxResponseHeaderBytes?: number;
  signal?: AbortSignal;
  accept?: string;
  headers?: Readonly<Record<string, string>>;
  fetcher?: typeof fetch;
  /** Optional request-scoped dispatcher, such as a locally scoped proxy agent. */
  dispatcher?: import('undici').Dispatcher;
  /** Optional resolver transport, separate from requests to the source host. */
  dnsOverHttpsFetcher?: typeof fetch;
  lookupAll?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}
