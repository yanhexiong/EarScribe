import { z } from 'zod';
import type { TranscriptCapabilities } from '@listening/contracts';
import {
  featureModelStatus,
  readSpeechPerformance,
  localOcrConfiguration,
  readSubtitleOcrPerformance,
  detectVideoSubtitleRegion,
  materialRevisionCatalog,
  componentRequired,
  mediaTool,
  type Runtime,
  type createInteractiveSubtitleOcr,
} from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { requestSignal } from './request-scope.js';
import { localSpeechConfiguration } from '@listening/runtime';

export function registerTranscriptWorkspaceRoutes(
  route: RouteRegistrar,
  runtime: Runtime,
  interactive: ReturnType<typeof createInteractiveSubtitleOcr>,
) {
  route('GET', '/materials/:id/revisions', (request) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    return materialRevisionCatalog(runtime, id);
  });
  route(
    'GET',
    '/materials/:id/transcript-capabilities',
    async (request): Promise<TranscriptCapabilities> => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      runtime.app.getMaterialDetail(id);
      const vision = featureModelStatus(runtime.dir, 'subtitleVision');
      const speech = featureModelStatus(runtime.dir, 'speech');
      const [local, localOcr] = await Promise.all([
        localSpeechConfiguration(requestSignal(request)),
        localOcrConfiguration(requestSignal(request)),
      ]);
      return {
        ocr: {
          local: localOcr,
          api: {
            configured: vision.configured,
            model: vision.model || null,
          },
          performance: await readSubtitleOcrPerformance(runtime.dir),
        },
        speech: {
          configured: speech.configured,
          model: (speech.model ?? '') || null,
          localConfigured: local.configured,
          local,
          reason: speech.configured ? null : speech.reason,
          secondsPerAudioSecond: await readSpeechPerformance(runtime.dir, speech.model ?? ''),
          pricePerMinuteCny: null,
        },
      };
    },
    { processingTimeoutMs: 5000 },
  );
  route(
    'POST',
    '/materials/:id/subtitle-ocr/detect-region',
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const input = z
        .object({ engine: z.enum(['local_bilingual', 'local_english']).default('local_bilingual') })
        .strict()
        .parse(request.body ?? {});
      const signal = requestSignal(request);
      if (runtime.desktop) {
        mediaTool('ffmpeg', runtime.dir);
        if (!(await localOcrConfiguration(signal)).configured)
          componentRequired('subtitle-ocr', '本地字幕 OCR 模型与运行环境', '安装');
      }
      return interactive.run(input.engine, signal, (engine) =>
        detectVideoSubtitleRegion(runtime, id, engine, signal),
      );
    },
    { processingTimeoutMs: 55_000 },
  );
}
