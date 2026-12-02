import { runtimeRecordDecoders } from '@listening/runtime';
import type { RouteRegistrar as Route } from './route-adapter.js';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AudioRegionAnalysisReport } from '@listening/contracts';
import { defaultAudioProcessingConfig } from '@listening/contracts';
import { DomainError } from '@listening/domain';
import {
  readTextProcessingConfig,
  materialProcessingOptionsSchema,
  resolveMaterialProcessingOptions,
  audioRegionSchema,
  validateAudioRegionReport,
  mediaTool,
  type Runtime,
  type StoredMedia,
} from '@listening/runtime';

const params = (r: FastifyRequest) => r.params as Record<string, string>;
export function registerAudioRegionRoutes(route: Route, runtime: Runtime) {
  const mediaFor = (id: string) => {
    const media = runtime.store.get('media', id, runtimeRecordDecoders.media);
    if (!media) throw new DomainError('not_found', '音频不存在');
    return media;
  };
  route('GET', '/media/:id/regions', (r) => {
    mediaFor(params(r).id);
    return (
      runtime.store.get('audioRegions', params(r).id, runtimeRecordDecoders.audioRegions) ?? null
    );
  });
  route('PUT', '/media/:id/regions', (r) => {
    const media = mediaFor(params(r).id);
    const input = z
      .object({
        expectedVersion: z.number().int().nonnegative(),
        regions: z.array(audioRegionSchema).max(10000),
      })
      .strict()
      .parse(r.body);
    return runtime.store.transaction(() => {
      const prior = runtime.store.get('audioRegions', media.id, runtimeRecordDecoders.audioRegions);
      if ((prior?.version ?? 0) !== input.expectedVersion)
        throw new DomainError('conflict', '音频区间已更新，请重新加载后修改');
      const config = readTextProcessingConfig(runtime).audio ?? defaultAudioProcessingConfig;
      const regions = input.regions.map((region) => {
        const old = prior?.regions.find((entry) => entry.id === region.id);
        return {
          ...region,
          origin:
            old &&
            old.origin === 'detected' &&
            old.startMs === region.startMs &&
            old.endMs === region.endMs &&
            old.kind === region.kind &&
            old.action === region.action
              ? ('detected' as const)
              : ('user' as const),
        };
      });
      const report = validateAudioRegionReport({
        mediaId: media.id,
        durationMs: media.durationMs,
        version: (prior?.version ?? 0) + 1,
        detectedAt: prior?.detectedAt ?? new Date().toISOString(),
        analysisComplete: prior ? (prior.analysisComplete ?? true) : false,
        settings: prior?.settings ?? {
          algorithm: 'ffmpeg-silencedetect',
          noiseDb: config.noiseDb,
          minimumSilenceMs: config.minSilenceMs,
          paddingMs: config.paddingMs,
        },
        regions,
      });
      return runtime.store.put('audioRegions', media.id, report);
    });
  });
  route('POST', '/materials/:id/analyze-audio', (r) => {
    const detail = runtime.app.getMaterialDetail(params(r).id);
    if (!detail.material.mediaId) throw new DomainError('validation_error', '请先添加音频');
    mediaFor(detail.material.mediaId);
    if (runtime.desktop) mediaTool('ffmpeg', runtime.dir);
    const input = z
      .object({ processingOptions: materialProcessingOptionsSchema.optional() })
      .strict()
      .parse(r.body ?? {});
    const processingOptions = resolveMaterialProcessingOptions(
      runtime,
      detail.revision?.id,
      input.processingOptions,
    );
    const queued = runtime.jobs
      .list()
      .find(
        (job) =>
          job.type === 'analyze_audio' &&
          job.input.materialId === detail.material.id &&
          JSON.stringify(job.input.processingOptions) === JSON.stringify(processingOptions) &&
          ['queued', 'running'].includes(job.status),
      );
    return {
      jobId: (
        queued ??
        runtime.jobs.enqueue('analyze_audio', {
          materialId: detail.material.id,
          title: detail.material.title,
          processingOptions,
        })
      ).id,
    };
  });
}
