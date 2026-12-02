import { defaultTransport } from './connection';
import { ApiFailure } from './transport';
export { ApiFailure as ProposedApiError } from './transport';
/** Frontend API for OCR and shelf export; OCR request/response types come from contracts. */
import type {
  SubtitleOcrEngineKind,
  MaterialRevisionSummary,
  SubtitleOcrPreview,
  SubtitleOcrPreviewInput,
  SubtitleOcrTaskInput,
  SubtitleRegionDetection,
  TaskRecord,
  TranscriptCapabilities,
  TranslationImportCapabilities,
  TranslationImportOptions,
  TranslationOrigin,
} from '@listening/contracts';

export type {
  SubtitleOcrPreview,
  SubtitleOcrPreviewInput,
  SubtitleOcrTaskInput,
  SubtitleRegion,
  SubtitleLineFilter,
} from '@listening/contracts';

/** The route itself does not exist yet (as opposed to a missing record). */
export class BackendPendingError extends Error {
  constructor(readonly feature: string) {
    super('后端尚未提供此功能（' + feature + '）');
    this.name = 'BackendPendingError';
  }
}

async function call<T>(feature: string, path: string, init: RequestInit = {}): Promise<T> {
  try {
    return await defaultTransport.request<T>(path, init);
  } catch (error) {
    // Fastify's unknown-route handler answers 404 without details; record lookups include them.
    if (
      error instanceof ApiFailure &&
      ((error.status === 404 && !error.details) || error.status === 501)
    )
      throw new BackendPendingError(feature);
    throw error;
  }
}

const post = (value: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(value) });

export const revisionCatalogApi = {
  list(materialId: string, signal?: AbortSignal) {
    return call<MaterialRevisionSummary[]>(
      'FE-42',
      '/materials/' + encodeURIComponent(materialId) + '/revisions',
      { signal },
    );
  },
};

/* ---------- FE-01 画面字幕识别 ---------- */

export type VideoSourceStatus =
  'ready' | 'downloading' | 'downloadable' | 'upload_required' | 'unsupported';

export interface VideoSourceView {
  materialId: string;
  status: VideoSourceStatus;
  /** Shown to the user when the video cannot be used or fetched. */
  reason: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  sourceUrl: string | null;
  /** Running `video_fetch` task, when status is `downloading`. */
  fetchJobId: string | null;
}

export function videoFrameUrl(materialId: string, atMs: number, width = 960) {
  return defaultTransport.resolveMediaAssetUrl(
    `/materials/${encodeURIComponent(materialId)}/video-source/frame?atMs=${Math.round(atMs)}&width=${width}`,
  );
}

export function videoPlaybackUrl(materialId: string) {
  return defaultTransport.resolveMediaAssetUrl(
    `/materials/${encodeURIComponent(materialId)}/video-source/playback`,
  );
}

export const subtitleOcrApi = {
  getTranscriptCapabilities(materialId: string, signal?: AbortSignal) {
    return call<TranscriptCapabilities>(
      'FE-01',
      '/materials/' + encodeURIComponent(materialId) + '/transcript-capabilities',
      { signal },
    );
  },
  detectRegion(
    materialId: string,
    engine: 'local_english' | 'local_bilingual',
    signal?: AbortSignal,
  ) {
    return call<SubtitleRegionDetection>(
      'FE-01',
      '/materials/' + encodeURIComponent(materialId) + '/subtitle-ocr/detect-region',
      { ...post({ engine }), signal },
    );
  },
  getVideoSource(materialId: string, signal?: AbortSignal) {
    return call<VideoSourceView>(
      'FE-01',
      '/materials/' + encodeURIComponent(materialId) + '/video-source',
      { signal },
    );
  },
  fetchVideo(materialId: string) {
    return call<TaskRecord>(
      'FE-01',
      '/materials/' + encodeURIComponent(materialId) + '/video-source/fetch',
      post({}),
    );
  },
  uploadVideo(materialId: string, file: File, signal?: AbortSignal) {
    const body = new FormData();
    body.set('video', file);
    return call<VideoSourceView>(
      'FE-01',
      '/materials/' + encodeURIComponent(materialId) + '/video-source/upload',
      { method: 'POST', body, signal },
    );
  },
  preview(materialId: string, input: SubtitleOcrPreviewInput, signal?: AbortSignal) {
    return call<SubtitleOcrPreview>(
      'FE-01',
      '/materials/' + encodeURIComponent(materialId) + '/subtitle-ocr/preview',
      { ...post(input), signal },
    );
  },
  start(input: SubtitleOcrTaskInput) {
    return call<TaskRecord>(
      'FE-01',
      '/materials/' + encodeURIComponent(input.materialId) + '/subtitle-ocr',
      post(input),
    );
  },
};

/* ---------- FE-02 合集导出 ---------- */

// The export contract is shared with the server; keep one definition.
import type { ShelfExportOptions, ShelfExportPlan, ShelfExportRecord } from '@listening/contracts';
export type {
  ShelfExportOptions,
  ShelfExportPlan,
  ShelfExportPlanPart,
  ShelfExportRecord,
  ShelfExportSplit,
  ShelfExportTranslation,
} from '@listening/contracts';

/* ---------- FE-03 句子中文翻译 ---------- */

export type TranslationSource = 'subtitle' | 'model' | 'user';

export interface SegmentTranslation {
  segmentId: string;
  text: string;
  source: TranslationSource;
  /** Finer than `source`; rows written before origins existed have none. */
  origin?: TranslationOrigin;
  version: number;
  updatedAt: string;
}

export interface RevisionTranslations {
  revisionId: string;
  language: 'zh-CN';
  items: SegmentTranslation[];
  model: { configured: boolean; name: string | null };
}

export interface GenerateTranslationsInput {
  /** `missing` fills sentences without a translation; `model` also redoes earlier AI ones. */
  scope: 'missing' | 'model';
  /** Limit to these sentences; omitted means the whole revision. */
  segmentIds?: string[];
}

export interface GenerateTranslationsOutput {
  translatedCount: number;
  skippedCount: number;
  warnings: string[];
}

export const translationApi = {
  list(revisionId: string) {
    return call<RevisionTranslations>(
      'FE-03',
      '/revisions/' + encodeURIComponent(revisionId) + '/translations',
    );
  },
  /** Empty text removes the translation. */
  save(revisionId: string, segmentId: string, text: string, expectedVersion: number | null) {
    return call<SegmentTranslation | { deleted: true }>(
      'FE-03',
      '/revisions/' +
        encodeURIComponent(revisionId) +
        '/translations/' +
        encodeURIComponent(segmentId),
      { method: 'PUT', body: JSON.stringify({ text, expectedVersion }) },
    );
  },
  generate(revisionId: string, input: GenerateTranslationsInput) {
    return call<TaskRecord>(
      'FE-03',
      '/revisions/' + encodeURIComponent(revisionId) + '/translations/generate',
      post(input),
    );
  },
  /** Chinese subtitles from a file, the platform or the picture, mapped onto the saved times. */
  importTranslations(revisionId: string, options: TranslationImportOptions) {
    return call<{ jobId: string }>(
      'FE-55',
      '/revisions/' + encodeURIComponent(revisionId) + '/translations/import',
      post(options),
    );
  },
  capabilities(materialId: string) {
    return call<TranslationImportCapabilities>(
      'FE-55',
      '/materials/' + encodeURIComponent(materialId) + '/translations/capabilities',
    );
  },
};

export function exportDownloadUrl(exportId: string) {
  return defaultTransport.resolveApiUrl('/exports/' + encodeURIComponent(exportId) + '/download');
}

export const shelfExportApi = {
  plan(shelfId: string, options: ShelfExportOptions, signal?: AbortSignal) {
    return call<ShelfExportPlan>(
      'FE-02',
      '/bookshelves/' + encodeURIComponent(shelfId) + '/exports/plan',
      { ...post(options), signal },
    );
  },
  create(shelfId: string, options: ShelfExportOptions) {
    return call<ShelfExportRecord>(
      'FE-02',
      '/bookshelves/' + encodeURIComponent(shelfId) + '/exports',
      post(options),
    );
  },
  list(shelfId: string) {
    return call<ShelfExportRecord[]>(
      'FE-02',
      '/bookshelves/' + encodeURIComponent(shelfId) + '/exports',
    );
  },
  remove(exportId: string) {
    return call<{ deleted: boolean }>('FE-02', '/exports/' + encodeURIComponent(exportId), {
      method: 'DELETE',
    });
  },
};
