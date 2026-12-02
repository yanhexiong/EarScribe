/** Replay saved API frames through production merge, translation storage and alignment; no API calls. */
import { parseArgs } from 'node:util';
import { mkdtemp, mkdir, readFile, copyFile, writeFile, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRuntime,
  saveMedia,
  videoDirectory,
  probe,
  materialRevision,
} from '@listening/runtime';
import type { SubtitleOcrPreviewFrame, SubtitleOcrTaskOutput } from '@listening/contracts';
import { defaultAdapters, JobRunner } from '../apps/worker/src/runner.js';
import { runAuditTask } from './run-audit-task.js';
const { values } = parseArgs({
  options: {
    frames: { type: 'string' },
    video: { type: 'string' },
    audio: { type: 'string' },
    output: { type: 'string' },
  },
});
if (!values.frames || !values.video || !values.audio || !values.output)
  throw new Error('--frames FRAMES.json --video PREPARED.mp4 --audio AUDIO.m4a --output DIR');
const frames: SubtitleOcrPreviewFrame[] = JSON.parse(await readFile(values.frames, 'utf8'));
if (
  !frames.length ||
  frames.length % 8 ||
  frames.some((f, i) => f.atMs !== i * 250 || !Array.isArray(f.lines))
)
  throw new Error('Replay requires a contiguous prefix of complete 8-frame batches at 4 fps');
const runtime = await createRuntime(await mkdtemp(join(tmpdir(), 'listening-ocr-replay-')));
try {
  const media = await saveMedia(
    runtime.dir,
    runtime.store,
    createReadStream(values.audio),
    'audit.m4a',
  );
  const material = runtime.app.createMaterial({
    title: 'Recorded API frame replay',
    mediaId: media.id,
    durationMs: media.durationMs,
  }).material;
  const durationMs = await probe(values.video);
  await mkdir(videoDirectory(runtime, material.id), { recursive: true });
  await copyFile(values.video, join(videoDirectory(runtime, material.id), 'prepared.mp4'));
  runtime.store.put('videoSources', material.id, {
    materialId: material.id,
    filename: 'prepared.mp4',
    width: 1280,
    height: 720,
    durationMs,
    sourceUrl: null,
  });
  const engineName = 'Recorded API frames - no recognition calls';
  const engineKey = createHash('sha256').update(engineName).digest('hex').slice(0, 16);
  const job = runtime.jobs.enqueue('subtitle_ocr', {
    materialId: material.id,
    baseRevisionId: null,
    region: { left: 0.04, right: 0.96, top: 0.86, bottom: 1 },
    engine: 'api',
    lineFilter: 'english',
    sampleFps: 4,
    rangeStartMs: 0,
    rangeEndMs: frames.length * 250,
    segmentation: 'sentence',
    timing: 'align',
    chineseAsTranslation: true,
  });
  const checkpoints: Record<string, unknown> = {};
  for (let offset = 0; offset < frames.length; offset += 8)
    checkpoints[`ocr-frames-${engineKey}-prepared.mp4-${offset}`] = frames.slice(
      offset,
      offset + 8,
    );
  runtime.jobs.update(job.id, { checkpoints });
  const adapters = defaultAdapters(runtime.dir);
  adapters.subtitleOcr = {
    name: engineName,
    restoreSpacing: false,
    recognize: async () => {
      throw new Error('Missing recorded frames: replay must never call a provider');
    },
  };
  const start = performance.now();
  const finished = await runAuditTask(runtime, new JobRunner(runtime, adapters), job.id);
  const result = finished.output as SubtitleOcrTaskOutput | undefined;
  if (!result?.revisionId) throw new Error('Replay did not produce a revision');
  const revision = materialRevision(runtime, material.id, result.revisionId);
  const translations = (
    runtime.store.read({ aggregate: 'revision', id: result.revisionId }).translations ?? []
  ).filter((t) => t.revisionId === result.revisionId);
  const alignment = runtime.store.get('alignments', result.revisionId);
  await mkdir(values.output, { recursive: true });
  const report = {
    mode: 'RECORDED_REAL_API_PREFIX_REPLAY',
    rangeMs: [0, frames.length * 250],
    frames: frames.length,
    requests: 0,
    imagesSent: 0,
    status: finished.status,
    ...result,
    wallMs: performance.now() - start,
    steps: finished.progress?.steps,
    audioTruth: 'No verified listening labels; timing clipping is not measured.',
  };
  await writeFile(join(values.output, 'report.json'), JSON.stringify(report, null, 2));
  await writeFile(
    join(values.output, 'revision.json'),
    JSON.stringify({ ...revision, translations }, null, 2),
  );
  await writeFile(
    join(values.output, 'alignment.json'),
    JSON.stringify(alignment ?? null, null, 2),
  );
  console.log(
    JSON.stringify({
      status: finished.status,
      frames: frames.length,
      segments: result.segmentCount,
      translations: result.translationCount,
      wallMs: report.wallMs,
      requests: 0,
    }),
  );
} finally {
  runtime.store.close();
  await rm(runtime.dir, { recursive: true, force: true });
}
