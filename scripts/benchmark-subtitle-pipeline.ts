/** Full-duration production frame extraction + local inference, exact 4 fps, isolated state. */
import { parseArgs } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  createRuntime,
  probe,
  videoDirectory,
  videoFrameBatch,
  RapidOcrEngine,
  classifyOcrLines,
} from '@listening/runtime';
import { mergeSubtitleFrames, segmentSubtitleCues } from '@listening/materials';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
const { values } = parseArgs({
  options: {
    video: { type: 'string' },
    output: { type: 'string' },
    'extract-only': { type: 'boolean' },
    crop: { type: 'string', default: 'english' },
  },
});
if (!values.video || !values.output)
  throw new Error(
    '--video PREPARED_720P.mp4 --output DIR [--crop default|english] [--extract-only]',
  );
await mkdir(values.output, { recursive: true });
const runtime = await createRuntime(await mkdtemp(join(tmpdir(), 'listening-speed-'))),
  durationMs = await probe(values.video);
const material = runtime.app.createMaterial({
  title: 'Benchmark',
  mediaId: 'scratch',
  durationMs,
}).material;
await mkdir(videoDirectory(runtime, material.id), { recursive: true });
await copyFile(values.video, join(videoDirectory(runtime, material.id), 'sample.mp4'));
runtime.store.put('videoSources', material.id, {
  filename: 'sample.mp4',
  width: 1280,
  height: 720,
  durationMs,
  frameRate: 29.97002997,
  sourceUrl: null,
});
const region =
  values.crop === 'default'
    ? { left: 0.04, right: 0.96, top: 0.72, bottom: 0.96 }
    : { left: 0.04, right: 0.96, top: 0.9375, bottom: 1 };
const width = values.crop === 'default' ? 960 : 1280;
const engine = new RapidOcrEngine();
let extractMs = 0,
  recognizeMs = 0,
  calls = 0,
  cached = 0;
const frames: SubtitleOcrPreviewFrame[] = [];
const cache = new Map<string, Awaited<ReturnType<typeof engine.recognize>>>();
const started = performance.now();
try {
  for (let offset = 0; offset < Math.ceil(durationMs / 250); offset += 8) {
    const times = Array.from(
      { length: Math.min(8, Math.ceil(durationMs / 250) - offset) },
      (_, i) => (offset + i) * 250,
    );
    const t = performance.now();
    const crops = await videoFrameBatch(runtime, material.id, times, width, region);
    extractMs += performance.now() - t;
    for (let i = 0; i < crops.length; i++) {
      const key = createHash('sha256').update(crops[i]!).digest('hex');
      let lines = cache.get(key);
      if (!lines && !values['extract-only']) {
        const file = join(runtime.dir, 'tmp', 'crop.jpg');
        await writeFile(file, crops[i]!);
        const t = performance.now();
        lines = await engine.recognize(file);
        recognizeMs += performance.now() - t;
        calls++;
        if (cache.size >= 64) cache.delete(cache.keys().next().value!);
        cache.set(key, lines);
      } else if (lines) cached++;
      frames.push({
        atMs: times[i]!,
        cropUrl: null,
        lines: classifyOcrLines(lines ?? [], 'english'),
      });
    }
    if (offset % 200 === 0)
      console.log(JSON.stringify({ frames: frames.length, extractMs, recognizeMs, calls, cached }));
  }
  const t = performance.now();
  const cues = mergeSubtitleFrames(frames, 250, durationMs);
  const sentences = segmentSubtitleCues(cues, 'sentence', {
    splitOnCommas: true,
    maxSentenceWords: 25,
  });
  const mergeMs = performance.now() - t;
  const report = {
    durationMs,
    sampleFps: 4,
    frames: frames.length,
    engine: values['extract-only'] ? 'none' : engine.name,
    region,
    width,
    extractMs,
    recognizeMs,
    mergeMs,
    calls,
    cached,
    cues: cues.length,
    sentences: sentences.length,
    wallMs: performance.now() - started,
    hostCpuContention:
      'Other audit jobs may be active; wall time is descriptive, not isolated benchmark',
  };
  await writeFile(join(values.output, 'report.json'), JSON.stringify(report, null, 2));
  await writeFile(join(values.output, 'frames.json'), JSON.stringify(frames));
  console.log(JSON.stringify(report, null, 2));
} finally {
  engine.close();
  runtime.store.close();
  await rm(runtime.dir, { recursive: true, force: true });
}
