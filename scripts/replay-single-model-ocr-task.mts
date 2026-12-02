import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import type { SubtitleOcrEngine } from '@listening/runtime';
import { createRuntime, materialRevision, runtimeRecordDecoders } from '@listening/runtime';
import { JobRunner, defaultAdapters } from '../apps/worker/src/runner.js';
import { SUBTITLE_KEYFRAME_ALGORITHM } from '../packages/runtime/src/subtitle-keyframes.js';
import {
  candidateTimeline,
  keyframeCheckpointBatches,
  type CandidateRun,
  type SingleModelFrame,
  type SingleModelManifest,
} from './lib/single-model-ocr.js';

const [dataDirArg, manifestArg, candidateArg, modeArg, outputArg] = process.argv.slice(2);
if (
  !dataDirArg ||
  !manifestArg ||
  !candidateArg ||
  !modeArg ||
  !outputArg ||
  !['baseline', 'candidate'].includes(modeArg)
)
  throw new Error(
    'Usage: pnpm exec tsx scripts/replay-single-model-ocr-task.mts DATA_DIR MANIFEST CANDIDATE|- baseline|candidate OUTPUT',
  );
const dataDir = dataDirArg;
const outputDir = outputArg;
const manifest = JSON.parse(await readFile(manifestArg, 'utf8')) as SingleModelManifest;
const candidate =
  modeArg === 'candidate'
    ? (JSON.parse(await readFile(candidateArg!, 'utf8')) as CandidateRun)
    : undefined;
const timeline: SingleModelFrame[] = candidate
  ? candidateTimeline(manifest, candidate)
  : manifest.baselineFrames;

for (const entry of manifest.entries) await access(entry.image);
const runtime = await createRuntime(dataDir);
try {
  const secretFile = join(dataDir, 'secrets.json');
  const hasSecrets = await access(secretFile).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );
  if (hasSecrets)
    throw new Error('Refusing OCR replay from a data directory containing secrets.json');
  const active = runtime.jobs
    .listSummaries()
    .filter((job) => ['queued', 'running'].includes(job.status));
  if (active.length)
    throw new Error(`Refusing replay with ${active.length} active tasks in the clone`);

  const materialId = 'material_80dbd01a-c157-4dfa-a2e3-b0aca15f2d91';
  const material = runtime.app.getMaterialDetail(materialId).material;
  const video = runtime.store.get('videoSources', materialId, runtimeRecordDecoders.videoSources);
  if (!video || material.currentRevisionId === null)
    throw new Error('LTT source material is incomplete');
  const task = runtime.jobs.enqueue('subtitle_ocr', {
    materialId,
    baseRevisionId: null,
    engine: 'local_bilingual',
    region: { left: 0, right: 1, top: 0.72, bottom: 1 },
    lineFilter: 'english',
    sampleFps: 4,
    rangeStartMs: null,
    rangeEndMs: null,
    segmentation: 'sentence',
    timing: 'subtitle',
    chineseAsTranslation: true,
  });
  const planVersion = manifest.keyframePlanKey.slice('ocrKeyframePlan-'.length);
  if (!planVersion) throw new Error('Missing keyframe plan version');
  const plan = {
    version: planVersion,
    frameCount: manifest.sampledFrameCount,
    extractionMs: manifest.baselinePerformance.keyframeExtractionMs ?? 0,
    selectionMs: manifest.baselinePerformance.keyframeSelectionMs ?? 0,
    entries: manifest.entries.map((entry) => ({
      atMs: entry.atMs,
      startIndex: entry.startIndex,
      endIndex: entry.endIndex,
      filename: entry.image,
      visualGroupStartMs:
        manifest.baselineFrames[entry.startIndex]?.visualGroupStartMs ?? entry.atMs,
    })),
  };
  runtime.jobs.checkpoint(task.id, manifest.keyframePlanKey, plan);
  runtime.jobs.checkpoint(task.id, 'textProcessingConfig', manifest.textProcessingConfig);
  const engineName = 'RapidOCR · EN PP-OCRv5 + 中文 PP-OCRv4（离线） · CPU';
  const engine: SubtitleOcrEngine = {
    name: engineName,
    streamKeyframes: true,
    framePipelineCpu: {
      totalBudget: 8,
      decodeThreads: 2,
      ocrBudget: 6,
      workers: 3,
      intraThreads: 2,
    },
    calibrationKind: 'local_bilingual',
    preferredWidth: 960,
    frameBatchSize: 32,
    cleanupLocalText: true,
    keyframeThreshold: 0.06,
    keyframeMaxReuseMs: 2500,
    adaptiveObservations: false,
    restoreSpacing: true,
    recognize: async () => {
      throw new Error('OCR model invocation blocked; replay requires saved frame checkpoints');
    },
    recognizeBatch: async () => {
      throw new Error('OCR model invocation blocked; replay requires saved frame checkpoints');
    },
    close: () => undefined,
    getProfile: () => ({}),
  };
  const frameBatchKey = ':frame-batch-32';
  const engineKey = createHash('sha256')
    .update(
      engineName +
        ':2500' +
        frameBatchKey +
        ':local-cleanup-v1:0.06:' +
        SUBTITLE_KEYFRAME_ALGORITHM,
    )
    .digest('hex')
    .slice(0, 16);
  const expectedR25Key = '173231f2d7ebd5e4';
  if (engineKey !== expectedR25Key) throw new Error(`Unexpected R25 engine key ${engineKey}`);
  for (const { offset, frames } of keyframeCheckpointBatches(manifest, timeline)) {
    runtime.jobs.checkpoint(task.id, `ocr-frames-${engineKey}-${video.filename}-${offset}`, frames);
  }

  const adapters = defaultAdapters(dataDir);
  adapters.subtitleOcr = engine;
  await new JobRunner(runtime, adapters).runOnce();
  const finished = runtime.jobs.get(task.id);
  if (!finished || finished.status !== 'needs_review')
    throw new Error(`OCR replay did not finish needs_review: ${finished?.status ?? 'missing'}`);
  const output = finished.output;
  if (!output || typeof output !== 'object' || !('revisionId' in output))
    throw new Error('OCR replay did not produce a transcript revision');
  const revisionId = String(output.revisionId);
  const revision = materialRevision(runtime, materialId, revisionId);
  const state = runtime.store.read({ aggregate: 'revision', id: revisionId });
  const translations = (state.translations ?? []).filter((item) => item.revisionId === revisionId);
  const chinese = new Map(translations.map((item) => [item.segmentId, item.text]));
  const hypothesis = {
    revisionId,
    segments: revision.segments.map((segment) => ({
      ordinal: segment.ordinal,
      startMs: segment.timeStartMs ?? 0,
      endMs: segment.timeEndMs ?? 0,
      english: segment.text,
      chinese: chinese.get(segment.id) ?? '',
    })),
  };
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, 'hypothesis.json'), JSON.stringify(hypothesis, null, 2) + '\n');
  await writeFile(join(outputDir, 'revision.json'), JSON.stringify(revision, null, 2) + '\n');
  await writeFile(
    join(outputDir, 'task.json'),
    JSON.stringify(
      {
        mode: modeArg,
        taskId: task.id,
        status: finished.status,
        output,
        currentRevisionBefore: material.currentRevisionId,
        inheritedUserTranslations: translations.filter((item) => item.source === 'user').length,
        framesFromCache: true,
        modelCalls: 0,
        acousticAlignment: false,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    JSON.stringify(
      {
        mode: modeArg,
        taskId: task.id,
        status: finished.status,
        segments: hypothesis.segments.length,
        translations: translations.length,
        inheritedUserTranslations: translations.filter((item) => item.source === 'user').length,
        modelCalls: 0,
        output: join(outputDir, 'hypothesis.json'),
      },
      null,
      2,
    ),
  );
} finally {
  runtime.store.close();
}
