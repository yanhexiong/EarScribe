/** Explicitly authorized real visual API -> saved translations -> local alignment acceptance. */
import { parseArgs } from 'node:util';
import { createReadStream } from 'node:fs';
import { mkdtemp, mkdir, copyFile, chmod, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createRuntime,
  saveMedia,
  attachVideo,
  probe,
  dataDirectory,
  createConfiguredSubtitleOcrEngine,
  materialRevision,
} from '@listening/runtime';
import type { SubtitleOcrPreviewFrame, SubtitleOcrTaskOutput } from '@listening/contracts';
import { JobRunner, defaultAdapters } from '../apps/worker/src/runner.js';
import { meterImageRequests } from './lib/api-audit-meter.js';
import { ProviderError } from '@listening/providers';

export async function auditFullSubtitleApi(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      video: { type: 'string' },
      audio: { type: 'string' },
      output: { type: 'string' },
      'data-dir': { type: 'string' },
      yes: { type: 'boolean' },
      'retry-transient': { type: 'boolean' },
      concurrency: { type: 'string', default: '1' },
      'all-frames': { type: 'boolean' },
    },
  });
  if (!values.video || !values.audio || !values.output)
    throw new Error('--video VIDEO.mp4 --audio AUDIO.m4a --output DIR [--data-dir DIR] [--yes]');
  if (!['1', '2'].includes(values.concurrency!)) throw new Error('--concurrency must be 1 or 2');
  const concurrency = Number(values.concurrency) as 1 | 2;
  const durationMs = Math.min(await probe(values.video), await probe(values.audio));
  const plannedImages = Math.ceil(durationMs / 250);
  const plannedRequests = Math.ceil(plannedImages / 8);
  const plan = {
    mode: 'REAL_API',
    durationMs,
    sampleFps: 4,
    plannedImagesUpperBound: plannedImages * 5,
    plannedRequestsUpperBound: plannedRequests * 5,
    transientJobAttempts: values['retry-transient'] ? 3 : 1,
    batchSize: 8,
    batchConcurrency: concurrency,
    region: { left: 0.04, right: 0.96, top: 0.86, bottom: 1 },
    note: 'Keyframe selection reduces sends. Upper bounds include at most 5 attempts per batch. --yes required.',
  };
  console.log(JSON.stringify(plan));
  if (!values.yes) return;
  const output = resolve(values.output);
  await mkdir(output, { recursive: true });
  // Preserve call ledgers: an output directory cannot accidentally conceal a previous paid run.
  await writeFile(join(output, 'plan.json'), JSON.stringify(plan, null, 2), { flag: 'wx' });
  const scratch = await mkdtemp(join(tmpdir(), 'listening-full-api-audit-'));
  const meter = meterImageRequests(join(output, 'calls.json'), {
    images: plan.plannedImagesUpperBound,
    requests: plan.plannedRequestsUpperBound,
  });
  const runtime = await createRuntime(scratch);
  let ticker: ReturnType<typeof setInterval> | undefined;
  const start = performance.now();
  try {
    await copyFile(
      join(values['data-dir'] ?? dataDirectory(), 'secrets.json'),
      join(scratch, 'secrets.json'),
    );
    await chmod(join(scratch, 'secrets.json'), 0o600);
    const media = await saveMedia(
      scratch,
      runtime.store,
      createReadStream(values.audio),
      'audit.m4a',
    );
    const material = runtime.app.createMaterial({
      title: 'Public video API acceptance',
      mediaId: media.id,
      durationMs: media.durationMs,
    }).material;
    await attachVideo(runtime, material.id, values.video, null);
    const prepareMs = performance.now() - start;
    const adapters = defaultAdapters(scratch);
    const engine = createConfiguredSubtitleOcrEngine(scratch, 'api');
    let recognizeMs = 0;
    const providerErrors: { kind: string; retryable: boolean; transportCode: string | null }[] = [];
    const recognitionIntervals: { start: number; end: number }[] = [];
    adapters.subtitleOcr = {
      name: engine.name,
      restoreSpacing: false,
      batchConcurrency: concurrency,
      keyframeThreshold: values['all-frames'] ? undefined : engine.keyframeThreshold,
      recognize: engine.recognize.bind(engine),
      onRetry: meter.recordRetry,
      onPlan: async (recognitionPlan) => {
        await writeFile(
          join(output, 'recognition-plan.json'),
          JSON.stringify(recognitionPlan, null, 2),
        );
        console.log(JSON.stringify({ stage: 'before_api', ...recognitionPlan }));
      },
      drainWarnings: () => engine.drainWarnings?.() ?? [],
      recognizeBatch: async (images, signal) => {
        const begin = performance.now();
        try {
          return await engine.recognizeBatch!(images, signal);
        } catch (error) {
          const provider = error instanceof ProviderError ? error : null;
          const cause = provider?.cause instanceof Error ? provider.cause.cause : undefined;
          const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
          providerErrors.push({
            kind: provider?.kind ?? 'unknown',
            retryable: provider?.retryable ?? false,
            transportCode:
              typeof code === 'string' &&
              /^(UND_ERR_SOCKET|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(code)
                ? code
                : null,
          });
          throw error;
        } finally {
          const end = performance.now();
          recognizeMs += end - begin;
          recognitionIntervals.push({ start: begin, end });
        }
      },
      close: () => engine.close?.(),
    };
    const job = runtime.jobs.enqueue('subtitle_ocr', {
      materialId: material.id,
      baseRevisionId: null,
      region: plan.region,
      engine: 'api',
      lineFilter: 'english',
      sampleFps: 4,
      rangeStartMs: null,
      rangeEndMs: null,
      segmentation: 'sentence',
      timing: 'align',
      chineseAsTranslation: true,
    });
    ticker = setInterval(() => {
      const current = runtime.jobs.get(job.id);
      const step = current?.progress?.steps.find((s) => s.key === current.progress?.currentStepKey);
      // No model names, provider URLs, errors or raw responses in periodic logs.
      console.log(
        JSON.stringify({
          stage: step?.key,
          done: step?.completedUnits,
          total: step?.totalUnits,
          requests: meter.snapshot().requests,
          images: meter.snapshot().images,
        }),
      );
    }, 30000);
    const taskStart = performance.now();
    const attemptMs: number[] = [];
    let retryWaitMs = 0;
    let jobAttempts = 0;
    while (jobAttempts < plan.transientJobAttempts) {
      const current = runtime.jobs.get(job.id)!;
      if (current.status !== 'queued') break;
      const wait = Math.max(0, Date.parse(current.nextRunAt ?? '') - Date.now()) || 0;
      if (wait) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        retryWaitMs += wait;
      }
      const attemptsBefore = current.attempts;
      const attemptStart = performance.now();
      const worked = await new JobRunner(runtime, adapters).runOnce();
      const elapsed = performance.now() - attemptStart;
      const after = runtime.jobs.get(job.id)!;
      if (after.attempts > attemptsBefore) {
        jobAttempts += after.attempts - attemptsBefore;
        attemptMs.push(elapsed);
      } else if (!worked) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    const taskMs = performance.now() - taskStart;
    const finished = runtime.jobs.get(job.id)!;
    const frames = Object.entries(finished.checkpoints)
      .filter(([key]) => key.startsWith('ocr-frames-'))
      .flatMap(([, frames]) => frames as SubtitleOcrPreviewFrame[])
      .sort((a, b) => a.atMs - b.atMs);
    await writeFile(join(output, 'frames.json'), JSON.stringify(frames));
    const result = finished.output as SubtitleOcrTaskOutput | undefined;
    if (!result?.revisionId) {
      await writeFile(
        join(output, 'failure.json'),
        JSON.stringify(
          {
            status: finished.status,
            framesSaved: frames.length,
            scheduledRetryCount: meter.snapshot().retries.length,
            progress: finished.progress?.steps.map((s) => ({
              key: s.key,
              done: s.completedUnits,
              total: s.totalUnits,
            })),
            keyframePlans: Object.entries(finished.checkpoints)
              .filter(([key]) => key.startsWith('ocrKeyframePlan-'))
              .map(([, value]) => {
                const p = value as {
                  frameCount: number;
                  entries: unknown[];
                  extractionMs: number;
                  selectionMs: number;
                };
                return {
                  sampledFrames: p.frameCount,
                  selectedFrames: p.entries.length,
                  extractionMs: p.extractionMs,
                  selectionMs: p.selectionMs,
                };
              }),
            providerErrors,
            taskMs,
            calls: meter.snapshot(),
            errorCategory:
              finished.status === 'cancelled'
                ? 'cancelled'
                : finished.status === 'queued'
                  ? 'transient_provider_failure'
                  : 'task_failure',
            error: 'Upstream error intentionally omitted.',
          },
          null,
          2,
        ),
      );
      throw new Error('Task did not produce a revision');
    }
    const revision = materialRevision(runtime, material.id, result.revisionId);
    const translations = (
      runtime.store.read({ aggregate: 'revision', id: result.revisionId }).translations ?? []
    ).filter((t) => t.revisionId === result.revisionId);
    await writeFile(
      join(output, 'revision.json'),
      JSON.stringify({ ...revision, translations }, null, 2),
    );
    await writeFile(
      join(output, 'alignment.json'),
      JSON.stringify(runtime.store.get('alignments', result.revisionId) ?? null, null, 2),
    );
    const steps = finished.progress?.steps ?? [];
    const stages = steps.map((step, index) => ({
      key: step.key,
      milliseconds:
        Date.parse(steps[index + 1]?.startedAt ?? finished.updatedAt) - Date.parse(step.startedAt),
    }));
    const framesMs =
      (stages.find((s) => s.key === 'frames')?.milliseconds ?? 0) +
      attemptMs.slice(0, -1).reduce((a, b) => a + b, 0);
    let recognitionWallMs = 0,
      coveredEnd = 0;
    for (const interval of recognitionIntervals.sort((a, b) => a.start - b.start)) {
      recognitionWallMs += Math.max(0, interval.end - Math.max(coveredEnd, interval.start));
      coveredEnd = Math.max(coveredEnd, interval.end);
    }
    const report = {
      ...plan,
      engine: engine.name,
      status: finished.status,
      ...result,
      frames: frames.length,
      imagesSent: meter.snapshot().images,
      requests: meter.snapshot().requests,
      prepareMs,
      taskMs,
      attemptMs,
      retryWaitMs,
      wallMs: performance.now() - start,
      recognizeMs,
      recognitionWallMs,
      providerErrors,
      scheduledRetryCount: meter.snapshot().retries.length,
      finalFailedBatches: 0,
      extractionAndCheckpointMs: framesMs - recognitionWallMs,
      stageTimingNote:
        'recognizeMs sums request intervals; recognitionWallMs is their union. Residual includes non-overlapped extraction/cache/checkpoint work, not pure extraction.',
      stages,
      audioTruth:
        'No manual listening labels; clipping and boundary error metrics remain unmeasured.',
    };
    await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify({
        status: report.status,
        segments: report.segmentCount,
        translations: report.translationCount,
        timingReview: report.timingReviewCount,
        requests: report.requests,
        images: report.imagesSent,
        wallMs: report.wallMs,
      }),
    );
  } finally {
    clearInterval(ticker);
    meter.restore();
    runtime.store.close();
    await rm(scratch, { recursive: true, force: true });
    console.log('Temporary runtime and credential copy deleted.');
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await auditFullSubtitleApi();
  } catch {
    console.error(
      'Full API audit failed; inspect sanitized calls/failure reports. No credential-bearing error is printed.',
    );
    process.exitCode = 1;
  }
}
