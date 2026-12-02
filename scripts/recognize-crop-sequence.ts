/** Full local EN OCR baseline for keyframe audits. Never reads provider configuration. */
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { RapidOcrEngine, classifyOcrLines } from '@listening/runtime';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
const { values } = parseArgs({
  options: { crops: { type: 'string' }, output: { type: 'string' } },
});
if (!values.crops || !values.output) throw new Error('--crops DIR --output DIR');
await mkdir(values.output, { recursive: true });
const manifest = JSON.parse(await readFile(join(values.crops, 'manifest.json'), 'utf8'));
const engine = new RapidOcrEngine();
const frames: SubtitleOcrPreviewFrame[] = [];
const begin = performance.now();
try {
  for (let i = 0; i < manifest.total; i++) {
    const atMs = i * manifest.stepMs;
    frames.push({
      atMs,
      cropUrl: null,
      lines: classifyOcrLines(await engine.recognize(join(values.crops, atMs + '.jpg')), 'english'),
    });
    if ((i + 1) % 200 === 0 || i + 1 === manifest.total) {
      await writeFile(join(values.output, 'frames.json'), JSON.stringify(frames));
      console.log(JSON.stringify({ done: i + 1, total: manifest.total }));
    }
  }
  await writeFile(
    join(values.output, 'report.json'),
    JSON.stringify({
      frames: frames.length,
      engine: engine.name,
      seconds: (performance.now() - begin) / 1000,
    }),
  );
} finally {
  engine.close();
}
