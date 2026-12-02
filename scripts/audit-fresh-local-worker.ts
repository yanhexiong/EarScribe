import { runtimeRecordDecoders } from '@listening/runtime';
/** Cold-client audit: local media + actual JobRunner/default adapters, no API configuration. */
import { getHeapStatistics } from 'node:v8';
import { parseArgs } from 'node:util';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRuntime, saveMedia, attachVideo, materialRevision } from '@listening/runtime';
import { JobRunner, defaultAdapters } from '../apps/worker/src/runner.js';
import type { SubtitleOcrTaskOutput, SubtitleOcrPreviewFrame } from '@listening/contracts';
import { runAuditTask } from './run-audit-task.js';
const { values } = parseArgs({
  options: Object.fromEntries(
    ['video', 'audio', 'data-dir', 'output', 'resume-task', 'legacy-replay'].map((k) => [
      k,
      { type: 'string' as const },
    ]),
  ),
});
const { video, audio, output } = values;
const dataDir = values['data-dir'];
if (!video || !audio || !output || !dataDir || !process.env.XDG_CACHE_HOME)
  throw new Error('--video --audio --data-dir --output and a fresh XDG_CACHE_HOME required');
if (resolve(dataDir).includes('/.local/share/listening'))
  throw new Error('Use a temporary data directory');
await mkdir(output, { recursive: true });
const runtime = await createRuntime(dataDir);
const events: {
  elapsedMs: number;
  step: string | undefined;
  detail: string | undefined;
  done: number | undefined;
}[] = [];
const started = performance.now();
let ticker: ReturnType<typeof setInterval> | undefined;
try {
  const source = values['resume-task']
    ? JSON.parse(await readFile(values['resume-task'], 'utf8'))
    : undefined;
  let materialId: string;
  if (
    source &&
    runtime.store
      .read({ aggregate: 'material', id: source.input.materialId })
      .materials.some((m) => m.id === source.input.materialId)
  )
    materialId = source.input.materialId;
  else {
    const media = await saveMedia(dataDir, runtime.store, createReadStream(audio), 'public.wav');
    const material = runtime.app.createMaterial({
      title: 'Cold client local OCR audit',
      mediaId: media.id,
      durationMs: media.durationMs,
    }).material;
    await attachVideo(runtime, material.id, video, null);
    materialId = material.id;
  }
  const job = runtime.jobs.enqueue('subtitle_ocr', {
    materialId,
    baseRevisionId: null,
    engine: 'local_english',
    region: { left: 0.04, right: 0.96, top: 0.9375, bottom: 1 },
    lineFilter: 'english',
    sampleFps: 4,
    rangeStartMs: null,
    rangeEndMs: null,
    segmentation: 'sentence',
    timing: 'align',
    chineseAsTranslation: false,
  });
  if (source)
    runtime.jobs.update(job.id, {
      checkpoints: Object.fromEntries(
        Object.entries(source.checkpoints)
          .filter(
            ([k]) =>
              k.startsWith('ocr-frames-') ||
              k.startsWith('ocr-observations-') ||
              k.startsWith('ocrKeyframePlan-') ||
              k === 'ocrWarnings',
          )
          .map(([k, v]) => [
            k.startsWith('ocr-frames-')
              ? k.replace(
                  /^(ocr-frames-[^-]+)-.*-(\d+)$/,
                  '$1-' +
                    runtime.store.get(
                      'videoSources',
                      materialId,
                      runtimeRecordDecoders.videoSources,
                    )!.filename +
                    '-$2',
                )
              : k,
            v,
          ]),
      ),
    });
  let last = '';
  let lastMemory = 0;
  const memorySamples: unknown[] = [];
  ticker = setInterval(() => {
    if (performance.now() - lastMemory > 1000) {
      lastMemory = performance.now();
      memorySamples.push({
        elapsedMs: performance.now() - started,
        ...process.memoryUsage(),
        heapPhysical: getHeapStatistics().total_physical_size,
        sqliteJobBytes:
          (
            runtime.store.db
              .prepare(
                "SELECT length(CAST(json AS BLOB)) AS bytes FROM records WHERE collection='jobs' AND id=?",
              )
              .get(job.id) as { bytes: number }
          )?.bytes ?? 0,
      });
    }
    const current = runtime.jobs.getProgress(job.id);
    const step = current?.steps.find((s) => s.key === current?.currentStepKey);
    const message = JSON.stringify([step?.key, step?.detail, step?.completedUnits]);
    if (message !== last) {
      last = message;
      const e = {
        elapsedMs: performance.now() - started,
        step: step?.key,
        detail: step?.detail,
        done: step?.completedUnits,
      };
      events.push(e);
      console.log(JSON.stringify(e));
    }
  }, 200);
  const adapters = defaultAdapters(runtime.dir);
  if (values['legacy-replay'] === 'true')
    adapters.subtitleOcr = {
      name: 'RapidOCR · EN PP-OCRv5（离线） · CPU',
      preferredWidth: 1280,
      cleanupLocalText: true,
      recognize: async () => {
        throw new Error('Legacy replay must use saved OCR checkpoints');
      },
    };
  const finished = await runAuditTask(runtime, new JobRunner(runtime, adapters), job.id);
  await writeFile(join(output, 'task.json'), JSON.stringify(finished, null, 2));
  await writeFile(join(output, 'node-memory.json'), JSON.stringify(memorySamples));
  await writeFile(join(output, 'events.json'), JSON.stringify(events, null, 2));
  if (finished.status !== 'succeeded' && finished.status !== 'needs_review')
    throw new Error(`Job ${finished.status}: ${finished.error}`);
  const result = finished.output as SubtitleOcrTaskOutput;
  const revision = materialRevision(runtime, materialId, result.revisionId);
  await writeFile(join(output, 'revision.json'), JSON.stringify(revision, null, 2));
  const frames = Object.entries(finished.checkpoints)
    .filter(([k]) => k.startsWith('ocr-frames-'))
    .flatMap(([, v]) => v as SubtitleOcrPreviewFrame[]);
  await writeFile(join(output, 'frames.json'), JSON.stringify(frames));
  await writeFile(
    join(output, 'observation-frames.json'),
    JSON.stringify(
      Object.entries(finished.checkpoints)
        .filter(([k]) => k.startsWith('ocr-observations-'))
        .flatMap(([, v]) => v as SubtitleOcrPreviewFrame[]),
    ),
  );
  await writeFile(
    join(output, 'observations.json'),
    JSON.stringify(finished.checkpoints.ocrObservations ?? null),
  );
  const assets: { path: string; bytes: number }[] = [];
  async function inventory(dir: string) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await inventory(p);
      else if (
        e.isFile() &&
        /\.(onnx|pth|pt)$/.test(p) &&
        !p.includes('/onnx/backend/') &&
        !p.includes('/onnxruntime/datasets/')
      )
        assets.push({
          path: p.replace(process.env.XDG_CACHE_HOME!, 'CACHE'),
          bytes: (await stat(p)).size,
        });
    }
  }
  await inventory(process.env.XDG_CACHE_HOME!);
  const steps = finished.progress?.steps ?? [];
  const report = {
    ...result,
    mode: source ? 'replay_ocr_checkpoints' : 'cold_full_worker',
    status: finished.status,
    wallSeconds: (performance.now() - started) / 1000,
    frames: frames.length,
    assets,
    stages: steps.map((s, i) => ({
      key: s.key,
      seconds:
        (Date.parse(steps[i + 1]?.startedAt ?? finished.updatedAt) - Date.parse(s.startedAt)) /
        1000,
    })),
    sampledEndpoints: revision.segments
      .filter((_, i) =>
        [0, 1, 10, 20, 40, 60, 80, 100, 110, revision.segments.length - 1].includes(i),
      )
      .map((s) => ({
        ordinal: s.ordinal,
        text: s.text,
        startMs: s.timeStartMs,
        endMs: s.timeEndMs,
        playbackStartMs: s.playbackStartMs,
        playbackEndMs: s.playbackEndMs,
        review: s.alignmentReview,
      })),
  };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  if (!result.alignmentEngine?.includes('wav2vec2') || !result.alignmentModelSha256)
    throw new Error('Fresh default did not use verified CTC');
  console.log(
    JSON.stringify({
      status: finished.status,
      engine: result.alignmentEngine,
      sha256: result.alignmentModelSha256,
      segments: result.segmentCount,
      seconds: report.wallSeconds,
    }),
  );
} finally {
  clearInterval(ticker);
  runtime.store.close();
}
