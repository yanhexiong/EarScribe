/** Apply the unchanged production detector to saved local crops; no OCR/API calls. */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SubtitleChangeDetector } from '../packages/runtime/src/subtitle-keyframes.js';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
const [input, crops, output] = process.argv.slice(2);
if (!input || !crops || !output)
  throw new Error(
    'Usage: tsx scripts/group-saved-subtitle-frames.ts FRAMES.json CROPS_DIR OUTPUT.json',
  );
const frames: SubtitleOcrPreviewFrame[] = JSON.parse(await readFile(input, 'utf8'));
const detector = new SubtitleChangeDetector();
let start = 0;
for (const frame of frames) {
  if (detector.accept(await readFile(join(crops, frame.atMs + '.jpg'))).changed) start = frame.atMs;
  frame.visualGroupStartMs = start;
}
await writeFile(output, JSON.stringify(frames));
console.log(
  JSON.stringify({
    frames: frames.length,
    groups: new Set(frames.map((f) => f.visualGroupStartMs)).size,
  }),
);
