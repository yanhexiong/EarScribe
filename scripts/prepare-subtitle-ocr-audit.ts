/** Prepare audit crops using the application's actual video conversion and frame extraction. */
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime, attachVideo, videoFrame, probe } from '@listening/runtime';

const [video, references] = process.argv.slice(2);
if (!video || !references)
  throw new Error('Usage: tsx scripts/prepare-subtitle-ocr-audit.ts VIDEO REFERENCES.json');
const samples = JSON.parse(await readFile(references, 'utf8')) as Array<{
  second: number;
  reference: string;
  [key: string]: unknown;
}>;
const root = await mkdtemp(join(tmpdir(), 'listening-ocr-audit-'));
const runtime = await createRuntime(join(root, 'runtime'));
try {
  const durationMs = await probe(video);
  const material = runtime.app.createMaterial({
    title: 'Isolated OCR audit',
    mediaId: 'audit-media',
    durationMs,
  }).material;
  await attachVideo(runtime, material.id, video, null);
  await mkdir(join(root, 'crops'));
  for (const sample of samples) {
    for (const [name, top, bottom, width] of [
      ['default', 0.72, 0.96, 960],
      ['complete', 0.86, 1, 960],
      ['english', 0.9375, 1, 1280],
    ] as const) {
      const image = await videoFrame(
        runtime,
        material.id,
        sample.second * 1000,
        width,
        { left: 0.04, right: 0.96, top, bottom },
        undefined,
        false,
      );
      sample[name] = join(root, 'crops', `${sample.second}-${name}.jpg`);
      await writeFile(sample[name] as string, image);
    }
  }
  const manifest = join(root, 'samples.json');
  await writeFile(manifest, JSON.stringify(samples, null, 2) + '\n');
  console.log(manifest);
} finally {
  runtime.store.close();
}
