import { join } from 'node:path';
import type {
  AudioProcessingConfig,
  AudioRegion,
  AudioRegionAnalysisReport,
  AudioRegionDetectionProgress,
  TextProcessingConfig,
} from '@listening/contracts';
import { defaultAudioProcessingConfig } from '@listening/contracts';
import { runtimeRecordDecoders } from '@listening/runtime';
import type { StoredMedia } from '@listening/runtime';
import type { JobContext } from './job-context.js';

export async function analyzeAudioJob(
  context: JobContext,
  processingConfig: TextProcessingConfig,
): Promise<{ materialId: string; mediaId: string; report: AudioRegionAnalysisReport }> {
  const { runtime, job } = context;
  context.progress('validate-audio', '校验材料并读取音频');
  const materialId = String(job.input.materialId ?? '');
  const detail = runtime.app.getMaterialDetail(materialId);
  const mediaId = detail.material.mediaId;
  if (!mediaId) throw new Error('材料没有对应音频');
  const media = runtime.store.get('media', mediaId, runtimeRecordDecoders.media);
  if (!media) throw new Error('音频文件不存在');
  context.finishStep('validate-audio', `音频时长 ${Math.round(media.durationMs / 1000)} 秒`);

  const config = processingConfig.audio ?? defaultAudioProcessingConfig;
  context.progress('silence-analysis', '检测长静音区间');
  const detected = await runAudioRegionAnalysis(context, media, config, 'refresh');
  context.finishStep(
    'silence-analysis',
    `重新分析完成，保留 ${detected.report.regions.length} 个静音与人工区间；原文和时间轴未修改`,
  );
  return { materialId, mediaId, report: detected.report };
}

export async function runAudioRegionAnalysis(
  context: JobContext,
  media: StoredMedia,
  config: AudioProcessingConfig,
  mode: 'reuse' | 'refresh',
): Promise<{ report: AudioRegionAnalysisReport; reused: boolean }> {
  const { runtime, job, adapters } = context;
  const existing = runtime.store.get('audioRegions', media.id, runtimeRecordDecoders.audioRegions);
  if (mode === 'reuse' && existing && existing.analysisComplete !== false)
    return { report: existing, reused: true };
  const expectedVersion = existing?.version ?? 0;
  const key = 'silence-analysis';
  const label = mode === 'refresh' ? '重新检测长静音区间' : '检测长静音区间';
  const controller = new AbortController();
  const cancellation = setInterval(() => {
    try {
      runtime.jobs.assertActive(job.id, job.runId);
    } catch {
      controller.abort();
    }
  }, 250);
  let detected: AudioRegionAnalysisReport;
  try {
    detected = await adapters.audioRegions(
      {
        mediaId: media.id,
        audioPath: join(runtime.dir, 'media', media.filename),
        durationMs: media.durationMs,
      },
      {
        minimumSilenceMs: config.minSilenceMs,
        noiseDb: config.noiseDb,
        paddingMs: config.paddingMs,
        signal: controller.signal,
        onProgress: (event: AudioRegionDetectionProgress) =>
          context.progress(key, label, {
            detail: audioAnalysisDetail(event),
            measuredProgress: event.progress ?? undefined,
            processedMs: event.processedMs ?? undefined,
            durationMs: event.durationMs,
            unit: 'seconds',
          }),
      },
    );
    runtime.jobs.assertActive(job.id, job.runId);
  } finally {
    clearInterval(cancellation);
  }

  const withDefaultAction: AudioRegionAnalysisReport = {
    ...detected,
    settings: {
      ...detected.settings,
      noiseDb: config.noiseDb,
      minimumSilenceMs: config.minSilenceMs,
      paddingMs: config.paddingMs,
    },
    regions: detected.regions.map((region) => ({ ...region, action: config.defaultAction })),
  };
  return runtime.store.transaction(() => {
    runtime.jobs.assertActive(job.id, job.runId);
    const current = runtime.store.get('audioRegions', media.id, runtimeRecordDecoders.audioRegions);
    if (mode === 'reuse') {
      if (current && (current.analysisComplete !== false || current.version !== expectedVersion))
        return { report: current, reused: true };
      const report = mergeAudioRegionReport(withDefaultAction, current, expectedVersion + 1);
      return { report: runtime.store.put('audioRegions', media.id, report), reused: false };
    }
    if ((current?.version ?? 0) !== expectedVersion)
      throw new Error('音频区间在分析期间已更新，请重新加载后再分析');
    const report = mergeAudioRegionReport(withDefaultAction, current, expectedVersion + 1);
    return { report: runtime.store.put('audioRegions', media.id, report), reused: false };
  });
}

function audioAnalysisDetail(event: AudioRegionDetectionProgress): string {
  if (event.processedMs == null)
    return event.stage === 'starting' ? '准备读取原始音频' : '等待 FFmpeg 扫描状态';
  return `已扫描 ${Math.floor(event.processedMs / 1000)} / ${Math.ceil(event.durationMs / 1000)} 秒`;
}

function mergeAudioRegionReport(
  detected: AudioRegionAnalysisReport,
  previous: AudioRegionAnalysisReport | undefined,
  version: number,
): AudioRegionAnalysisReport {
  const userRegions = previous?.regions.filter((region) => region.origin === 'user') ?? [];
  const keepRanges = userRegions
    .filter((region) => region.action === 'keep')
    .sort((left, right) => left.startMs - right.startMs);
  const regions: AudioRegion[] = [];
  for (const region of detected.regions) {
    let pieces: Array<{ startMs: number; endMs: number }> = [
      { startMs: region.startMs, endMs: region.endMs },
    ];
    for (const keep of keepRanges) {
      pieces = pieces.flatMap((piece) => {
        if (keep.endMs <= piece.startMs || keep.startMs >= piece.endMs) return [piece];
        return [
          ...(keep.startMs > piece.startMs
            ? [{ startMs: piece.startMs, endMs: keep.startMs }]
            : []),
          ...(keep.endMs < piece.endMs ? [{ startMs: keep.endMs, endMs: piece.endMs }] : []),
        ];
      });
    }
    for (const [index, piece] of pieces.entries())
      if (piece.endMs > piece.startMs)
        regions.push({
          ...region,
          id: index === 0 ? region.id : `${region.id}:part:${index}`,
          ...piece,
        });
  }
  regions.push(...userRegions);
  return {
    ...detected,
    version,
    regions: regions.sort(
      (left, right) => left.startMs - right.startMs || left.endMs - right.endMs,
    ),
  };
}
