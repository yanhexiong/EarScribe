import type { TranslationImportCapabilities } from '@listening/contracts';
import {
  featureModelStatus,
  localOcrConfiguration,
  revisionMetadata,
  selectVideoSourceParser,
  translationImportOptionsSchema,
  videoSourceView,
  componentRequired,
  MEDIA_TOOLS,
  mediaTool,
  resolveMediaTool,
} from '@listening/runtime';
import { DomainError } from '@listening/domain';
import type { Runtime } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { params, body } from './server-route-input.js';
import { requestSignal } from './request-scope.js';

/** Enqueue translation-only work without changing the transcript revision. */
export function registerTranslationImportRoutes(route: RouteRegistrar, runtime: Runtime): void {
  route(
    'GET',
    '/materials/:id/translations/capabilities',
    async (request): Promise<TranslationImportCapabilities> => {
      const materialId = params(request).id;
      const { material } = runtime.app.getMaterialDetail(materialId);
      const sourceUrl = material.sourceUrl;
      const video = videoSourceView(runtime, materialId);
      const local = await localOcrConfiguration();
      const api = featureModelStatus(runtime.dir, 'subtitleVision');
      const platformUrl = Boolean(
        sourceUrl && ['youtube', 'bilibili'].includes(selectVideoSourceParser(sourceUrl).id),
      );
      const mediaAvailable =
        !runtime.desktop || MEDIA_TOOLS.every((tool) => resolveMediaTool(tool, runtime.dir));
      const ocrReady = video.status === 'ready';
      return {
        subtitleFile: { available: true },
        captionTrack: {
          available: platformUrl,
          sourceUrl: platformUrl ? sourceUrl : null,
          requiresProbe: platformUrl,
          reason: platformUrl ? '请先检查平台字幕轨。' : '此材料没有受支持的平台视频来源链接。',
        },
        ocr: {
          available: mediaAvailable && ocrReady && (local.configured || api.configured),
          reason: !mediaAvailable
            ? '画面字幕识别需先下载媒体处理工具（FFmpeg）。'
            : !ocrReady
              ? '请先下载或上传视频画面。'
              : local.configured || api.configured
                ? null
                : (local.reason ?? api.reason ?? '尚无可用的画面字幕识别引擎。'),
        },
      };
    },
  );

  route('POST', '/revisions/:id/translations/import', async (request) => {
    const revisionId = params(request).id;
    const input = translationImportOptionsSchema.parse(body(request));
    const revision = revisionMetadata(runtime, revisionId);
    if (!revision) throw new DomainError('not_found', '文稿修订不存在。', { entityId: revisionId });
    if (runtime.desktop && input.source.kind === 'ocr') {
      mediaTool('ffmpeg', runtime.dir);
      if (
        input.source.engine !== 'api' &&
        !(await localOcrConfiguration(requestSignal(request))).configured
      )
        componentRequired('subtitle-ocr', '本地字幕 OCR 模型与运行环境', '安装');
    }
    if (
      input.source.kind === 'caption_track' &&
      !runtime.app.getMaterialDetail(revision.materialId).material.sourceUrl
    )
      throw new DomainError('validation_error', '这份材料没有平台视频来源链接，无法读取字幕轨。');
    const snapshot = runtime.app.captureTranslationImportSnapshot(revisionId);
    const job = runtime.jobs.enqueue('translation_import', {
      revisionId,
      source: input.source,
      overwrite: input.overwrite ?? 'empty_only',
      expectedTranslationVersions: snapshot.translationVersions,
      expectedRevisionVersion: snapshot.revisionVersion,
    });
    return { jobId: job.id };
  });
}
