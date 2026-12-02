/** Evaluate cleanup at fixed public reference timestamps; never calls a model. */
import { readFile, writeFile } from 'node:fs/promises';
import { cleanLocalSubtitleFrames, mergeLocalSubtitleFrames } from '@listening/materials';
import { scoreOcrRows } from './lib/ocr-audit.js';
const [input, references, output] = process.argv.slice(2);
if (!input || !references || !output)
  throw new Error(
    'Usage: tsx scripts/score-cleaned-subtitle-ocr.ts FRAMES.json REFERENCES.json OUTPUT.json',
  );
const frames = JSON.parse(await readFile(input, 'utf8'));
const refs = JSON.parse(await readFile(references, 'utf8'));
const cleaned = cleanLocalSubtitleFrames(frames);
const { cues } = mergeLocalSubtitleFrames(cleaned.frames, 250, frames.at(-1).atMs + 250);
const rows = refs.map((r: any) => ({
  ...r,
  seconds: 0,
  hypothesis:
    cues.find((c) => c.startMs <= r.second * 1000 && c.endMs > r.second * 1000)?.text ?? '',
}));
const { meanSeconds: unused, ...metrics } = scoreOcrRows(rows);
await writeFile(output, JSON.stringify({ metrics, rows }, null, 2));
console.log(JSON.stringify(metrics));
