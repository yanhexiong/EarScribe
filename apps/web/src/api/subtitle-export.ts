import type { SubtitleExportFormat, SubtitleExportPreview } from '@listening/contracts';
import { defaultTransport } from './connection';

const path = (revisionId: string, format: SubtitleExportFormat) =>
  `/revisions/${encodeURIComponent(revisionId)}/subtitle-export/${format}`;

export function previewSubtitles(
  revisionId: string,
  format: SubtitleExportFormat,
  signal?: AbortSignal,
) {
  return defaultTransport.request<SubtitleExportPreview>(path(revisionId, format), { signal });
}

export function subtitleDownloadUrl(
  revisionId: string,
  format: SubtitleExportFormat,
  bom: boolean,
) {
  return defaultTransport.resolveApiUrl(
    `${path(revisionId, format)}/${bom ? 'utf8-bom' : 'utf8'}/download`,
  );
}
