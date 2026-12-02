/** Public-video calibration extraction using the exact production FFmpeg batch path. No API. */
import { parseArgs } from 'node:util';
import { mkdir, mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime, videoDirectory, videoFrameBatch, probe } from '@listening/runtime';
const { values } = parseArgs({
  options: {
    video: { type: 'string' },
    output: { type: 'string' },
    top: { type: 'string', default: '0.86' },
    width: { type: 'string', default: '960' },
  },
});
if (!values.video || !values.output) throw new Error('--video PREPARED.mp4 --output DIR');
const runtime = await createRuntime(await mkdtemp(join(tmpdir(), 'keyframe-calibration-')));
try {
  const durationMs = await probe(values.video);
  const material = runtime.app.createMaterial({
    title: 'Keyframe calibration',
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
  await mkdir(values.output, { recursive: true });
  const start = performance.now(),
    total = Math.ceil(durationMs / 250);
  for (let offset = 0; offset < total; offset += 8) {
    const times = Array.from({ length: Math.min(8, total - offset) }, (_, i) => (offset + i) * 250);
    const crops = await videoFrameBatch(runtime, material.id, times, Number(values.width), {
      left: 0.04,
      right: 0.96,
      top: Number(values.top),
      bottom: 1,
    });
    await Promise.all(
      crops.map((bytes, i) => writeFile(join(values.output!, times[i] + '.jpg'), bytes)),
    );
    if (offset % 400 === 0) console.log(JSON.stringify({ done: offset + crops.length, total }));
  }
  await writeFile(
    join(values.output, 'manifest.json'),
    JSON.stringify({
      durationMs,
      total,
      stepMs: 250,
      region: { left: 0.04, right: 0.96, top: Number(values.top), bottom: 1 },
      extractMs: performance.now() - start,
    }),
  );
} finally {
  runtime.store.close();
  await rm(runtime.dir, { recursive: true, force: true });
}
