import { DomainError } from '@listening/domain';
import {
  createInteractiveSubtitleOcr,
  materialRevision,
  previewSubtitleOcr,
  subtitlePreviewSchema,
  subtitleTaskSchema,
  videoSourceView,
  localOcrConfiguration,
  mediaTool,
  componentRequired,
  type Runtime,
} from '@listening/runtime';
import type { FastifyRequest } from 'fastify';
import type { RouteRegistrar as Route } from './route-adapter.js';
import { requestSignal } from './request-scope.js';
import { publicTask } from './task-routes.js';

const id = (request: FastifyRequest) => (request.params as { id: string }).id;

export function registerSubtitleOcrRoutes(
  route: Route,
  runtime: Runtime,
  interactiveOcr: ReturnType<typeof createInteractiveSubtitleOcr>,
): void {
  const checkLocal = async (engine: string, signal: AbortSignal) => {
    if (!runtime.desktop) return;
    mediaTool('ffmpeg', runtime.dir);
    if (engine !== 'api' && !(await localOcrConfiguration(signal)).configured)
      componentRequired('subtitle-ocr', '本地字幕 OCR 模型与运行环境', '安装');
  };
  route(
    'POST',
    '/materials/:id/subtitle-ocr/preview',
    async (request) => {
      const input = subtitlePreviewSchema.parse(request.body);
      await checkLocal(input.engine ?? 'local_bilingual', requestSignal(request));
      return interactiveOcr.run(
        input.engine ?? 'local_bilingual',
        requestSignal(request),
        async (selected) => {
          const started = performance.now();
          const beforeInference = selected.getProfile?.().wallSeconds ?? 0;
          const result = await previewSubtitleOcr(
            runtime,
            id(request),
            input,
            selected,
            requestSignal(request),
          );
          const elapsedMs = performance.now() - started;
          const inferenceSeconds = (selected.getProfile?.().wallSeconds ?? 0) - beforeInference;
          return {
            ...result,
            performance: {
              elapsedMs,
              processedFrames: result.frames.length,
              secondsPerFrame:
                (inferenceSeconds > 0 ? inferenceSeconds : elapsedMs / 1000) / result.frames.length,
            },
          };
        },
      );
    },
    { processingTimeoutMs: 55_000 },
  );
  route('POST', '/materials/:id/subtitle-ocr', async (request) => {
    const input = subtitleTaskSchema.parse(request.body);
    if (input.materialId !== id(request))
      throw new DomainError('validation_error', '材料 ID 不一致');
    await checkLocal(input.engine ?? 'local_bilingual', requestSignal(request));
    const view = videoSourceView(runtime, id(request));
    if (view.status !== 'ready') throw new DomainError('validation_error', '请先准备视频画面');
    if (input.baseRevisionId) materialRevision(runtime, id(request), input.baseRevisionId);
    if (
      (input.rangeEndMs ?? view.durationMs!) > view.durationMs! ||
      (input.rangeStartMs ?? 0) >= view.durationMs!
    )
      throw new DomainError('validation_error', '识别范围超出视频');
    return publicTask(runtime.jobs.enqueue('subtitle_ocr', { ...input }));
  });
}
