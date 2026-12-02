import { safeFetchText } from './safe-fetch.js';
import {
  SafeFetchError,
  type SafeFetchOptions,
  type SourceAdapter,
  type SourceDetail,
  type SourceFilters,
  type SourceImport,
} from './types.js';

const ieltsCatalog =
  'https://www.ielts.org/take-a-test/preparation-resources/sample-test-questions/academic-test';
const ieltsTranscriptRoot =
  'https://ielts.org/cdn/computer-delivered-sample-tests-listening/ielts-listening-computer-delivered-';
const toeflCatalog = 'https://www.ets.org/s/toefl/free-practice/listening.html';
const toeflTranscript =
  'https://www.ets.org/pdfs/toefl/toefl-ibt-free-practice-test-large-print.pdf';
const toeflAudioRoot = 'https://www.ets.org/s/toefl/free-practice/Quickprep/';

interface ExamItem {
  id: string;
  title: string;
  part: number;
  style: string;
  audio: string[];
  transcript: string;
  sourcePage?: string;
  pdfPages?: { start: number; end: number; omitNumericFooters?: boolean };
  omitPdfLeadingHeadings?: readonly string[];
}

const ieltsItems: ExamItem[] = (
  [
    [
      1,
      'Second-hand furniture',
      'social_conversation',
      'note-completion',
      189693163,
      189696078,
      ['Sample Listening Note Completion', 'Tapescript'],
    ],
    [
      2,
      'Tour of a US town',
      'social_monologue',
      'plan-map-diagram-labelling',
      189692991,
      189695339,
      ['Sample Listening Plan/Map/Diagram Labelling', 'Recording Transcript'],
    ],
    [
      3,
      'Studying at the Open University',
      'academic_conversation',
      'sentence-completion',
      189691940,
      189694885,
      ['Tapescript for IELTS Listening', 'Sample Listening Sentence Completion'],
    ],
    [
      4,
      'Learner persistence',
      'academic_monologue',
      'table-completion',
      189688623,
      189652254,
      ['Sample Listening Table Completion', 'Recording Transcript'],
    ],
  ] as const
).map(([part, title, style, slug, audio, run, omitPdfLeadingHeadings]) => ({
  id: slug,
  title: `IELTS Part ${part} · ${title}`,
  part,
  style,
  audio: [
    `https://ielts.inspera.com/file/cil/content_item_53239007_${audio}/audio?cacheable=true&assessmentRunId=${run}`,
  ],
  transcript: `${ieltsTranscriptRoot}${slug}-transcript.pdf`,
  sourcePage: `https://ielts.inspera.com/player/?assessmentRunId=${run}&context=exam`,
  omitPdfLeadingHeadings,
}));

const toeflItems: ExamItem[] = [
  { part: 1, title: 'Retirement Party', style: 'conversation', start: 71, end: 79, lastClip: 2 },
  { part: 2, title: 'Bat Acoustics', style: 'lecture', start: 88, end: 102, lastClip: 9 },
  {
    part: 3,
    title: 'Graduation Requirements',
    style: 'conversation',
    start: 111,
    end: 117,
    lastClip: 2,
  },
  { part: 4, title: 'Habitat Selection', style: 'lecture', start: 125, end: 139, lastClip: 9 },
  { part: 5, title: 'Birch Bark Canoes', style: 'lecture', start: 147, end: 158, lastClip: 5 },
].map(({ part, title, style, start, end, lastClip }) => ({
  id: `practice-set-${part}`,
  title: `TOEFL · ${title}`,
  part,
  style,
  audio: Array.from(
    { length: lastClip - 1 },
    (_, index) => `${toeflAudioRoot}listen${part}-0-${index + 2}.mp3`,
  ),
  transcript: toeflTranscript,
  pdfPages: { start, end, omitNumericFooters: true },
}));

const catalogs = [
  {
    id: 'ielts_listening',
    exam: 'ielts',
    title: 'IELTS Listening 官方样题',
    description: 'IELTS 官方公开样题，覆盖 Part 1–4，配原始录音和原文。',
    url: ieltsCatalog,
    attribution: 'IELTS Partners',
    marker: 'ielts-listening-computer-delivered-note-completion-transcript.pdf',
    level: 'IELTS practice',
    items: ieltsItems,
    mediaHosts: ['ielts.inspera.com', 'dnxu7kn61bgbn.cloudfront.net'],
    documentHosts: ['ielts.org'],
  },
  {
    id: 'toefl_listening',
    exam: 'toefl',
    title: 'TOEFL iBT Listening 官方样题',
    description: 'ETS 公开的旧版听力练习，含校园对话与学术讲座。',
    url: toeflCatalog,
    attribution: 'Educational Testing Service (ETS)',
    marker: 'listen1-0-2.mp3',
    level: 'TOEFL iBT practice (legacy format)',
    items: toeflItems,
    mediaHosts: ['www.ets.org'],
    documentHosts: ['www.ets.org'],
    maxResponseHeaderBytes: 64 * 1024,
  },
];

export const examSourceProfiles = catalogs.map(({ id, title, description }) => ({
  id,
  title,
  description,
  subtitle: title,
  color: 'mint',
  ruleRevision: 1,
}));

type ExamCatalog = (typeof catalogs)[number];
type FetchOverrides = Pick<SafeFetchOptions, 'fetcher' | 'lookupAll' | 'timeoutMs'>;

export class OfficialExamSourceAdapter implements SourceAdapter {
  readonly id: string;

  constructor(
    private readonly catalog: ExamCatalog,
    private readonly fetchOverrides: FetchOverrides = {},
  ) {
    this.id = catalog.id;
  }

  async discover(filters: SourceFilters = {}, cursor: string | null = null, signal?: AbortSignal) {
    const { catalog } = this;
    const page = await safeFetchText(catalog.url, {
      allowedHosts: [new URL(catalog.url).hostname],
      maxBytes: 4 * 1024 * 1024,
      signal,
      maxResponseHeaderBytes: catalog.maxResponseHeaderBytes,
      ...this.fetchOverrides,
    });
    if (!page.response.contentType?.includes('html') || !page.text.includes(catalog.marker))
      throw new SafeFetchError('http_status', catalog.title + '：目录内容已变更');
    const query = filters.query?.trim().toLowerCase();
    const matches = catalog.items.filter(
      (item) =>
        (!query || `${item.title} ${item.style}`.toLowerCase().includes(query)) &&
        (!filters.difficulty || filters.difficulty.toLowerCase() === catalog.level.toLowerCase()) &&
        (!filters.series || filters.series.toLowerCase() === catalog.exam),
    );
    const offset = cursor && /^\d{1,5}$/.test(cursor) ? Number(cursor) : 0;
    const limit = Math.min(Math.max(Math.trunc(filters.limit ?? 20), 1), 50);
    const items = matches.slice(offset, offset + limit).map((item) => this.candidate(item));
    return {
      sourceId: this.id,
      items,
      nextCursor: offset + items.length < matches.length ? String(offset + items.length) : null,
      refreshedAt: new Date().toISOString(),
    };
  }

  async inspect(sourceItemId: string): Promise<SourceDetail> {
    const item = this.catalog.items.find((candidate) => candidate.id === sourceItemId);
    if (!item) throw new SafeFetchError('invalid_url', '没有此官方听力样题');
    return {
      ...this.candidate(item),
      audioUrl: item.audio[0],
      additionalAudioUrls: item.audio.slice(1),
      audioMimeType: 'audio/mpeg',
      allowedMediaHosts: this.catalog.mediaHosts,
      allowedDocumentHosts: this.catalog.documentHosts,
      transcriptUrl: item.transcript,
      transcriptFormat: 'pdf',
      transcriptMimeType: 'application/pdf',
      attribution: this.catalog.attribution,
    };
  }

  async import(sourceItemId: string): Promise<SourceImport> {
    const detail = await this.inspect(sourceItemId);
    const item = this.catalog.items.find((candidate) => candidate.id === sourceItemId)!;
    return {
      ...detail,
      documentResource: {
        url: detail.transcriptUrl,
        format: detail.transcriptFormat,
        mimeType: detail.transcriptMimeType,
        filename: new URL(detail.transcriptUrl).pathname.split('/').at(-1)!,
        pdfPages: item.pdfPages,
        omitPdfLeadingHeadings: item.omitPdfLeadingHeadings,
      },
    };
  }

  private candidate(item: ExamItem) {
    return {
      sourceId: this.id,
      id: item.id,
      sourceItemId: item.id,
      sourceUrl: item.sourcePage ?? this.catalog.url,
      title: item.title,
      summary: null,
      difficulty: this.catalog.level,
      durationMs: null,
      metadata: {
        exam: this.catalog.exam,
        series: this.catalog.title,
        difficulty: this.catalog.level,
        level: this.catalog.level,
        style: item.style,
        part: item.part,
        profileId: this.id,
        profileRevision: 1,
      },
    };
  }
}

export function createOfficialExamSourceAdapters(fetchOverrides?: FetchOverrides): SourceAdapter[] {
  return catalogs.map((catalog) => new OfficialExamSourceAdapter(catalog, fetchOverrides));
}
