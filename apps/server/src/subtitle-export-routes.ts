import { subtitleExportFormats, type SubtitleExportPreview } from '@listening/contracts';
import { DomainError, translationSegments } from '@listening/domain';
import { renderSubRip, subtitleExportSegments } from '@listening/materials';
import { featureModelStatus, type Runtime } from '@listening/runtime';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { RouteRegistrar } from './route-adapter.js';

const formatSchema = z.enum(subtitleExportFormats);

function readSubtitleExport(runtime: Runtime, request: FastifyRequest) {
  const { id, format: formatValue } = request.params as { id: string; format: string };
  const format = formatSchema.parse(formatValue);
  const state = runtime.store.read({ aggregate: 'revision', id });
  const segments = translationSegments(state, id);
  const revision = state.materialRevisions.find((item) => item.id === id)!;
  const title = state.materials.find((item) => item.id === revision.materialId)!.title;
  const translations = (state.translations ?? []).filter((item) => item.revisionId === id);
  const { cues, skippedCount } = subtitleExportSegments(segments, translations);
  const missing = cues.filter((cue) => !cue.translation);
  const savedTranslationIds = new Set(translations.map((item) => item.segmentId));
  const missingSegmentIds = missing
    .filter((cue) => !savedTranslationIds.has(cue.segmentId))
    .map((cue) => cue.segmentId);
  const exportable = format === 'source' ? cues : cues.filter((cue) => cue.translation);
  const safeTitle = Array.from(title.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, ' ').trim())
    .slice(0, 100)
    .join('');
  return {
    format,
    filename: `${safeTitle || 'subtitles'}-${format}.srt`,
    cues,
    exportable,
    skippedCount,
    missingTranslationCount: missing.length,
    invalidTranslationCount: missing.length - missingSegmentIds.length,
    missingSegmentIds,
  };
}

export function registerSubtitleExportRoutes(
  route: RouteRegistrar,
  server: FastifyInstance,
  runtime: Runtime,
) {
  route('GET', '/revisions/:id/subtitle-export/:format', (request): SubtitleExportPreview => {
    const {
      format,
      filename,
      cues,
      exportable,
      skippedCount,
      missingTranslationCount,
      missingSegmentIds,
      invalidTranslationCount,
    } = readSubtitleExport(runtime, request);
    return {
      filename,
      cueCount: cues.length,
      missingTranslationCount,
      invalidTranslationCount,
      missingSegmentIds,
      skippedCount,
      modelConfigured:
        missingTranslationCount > 0 && featureModelStatus(runtime.dir, 'translation').configured,
      sample: renderSubRip(exportable.slice(0, 4), format),
    };
  });
  server.get(
    '/api/v1/revisions/:id/subtitle-export/:format/:encoding/download',
    (request, reply) => {
      const encoding = z
        .enum(['utf8', 'utf8-bom'])
        .parse((request.params as { encoding: string }).encoding);
      const { format, filename, cues, missingTranslationCount } = readSubtitleExport(
        runtime,
        request,
      );
      if (!cues.length) throw new DomainError('invalid_transition', '没有可导出的已定时字幕');
      if (format !== 'source' && missingTranslationCount)
        throw new DomainError('invalid_transition', '此版本缺少字幕译文');
      const text = renderSubRip(cues, format);
      const encodedFilename = encodeURIComponent(Buffer.from(filename).toString()).replace(
        /[!'()*]/gu,
        (char) => '%' + char.charCodeAt(0).toString(16),
      );
      return reply
        .type('application/x-subrip; charset=utf-8')
        .header('Cache-Control', 'private, no-store')
        .header(
          'Content-Disposition',
          `attachment; filename="subtitles.srt"; filename*=UTF-8''${encodedFilename}`,
        )
        .send(Buffer.from((encoding === 'utf8-bom' ? '\ufeff' : '') + text, 'utf8'));
    },
  );
}
