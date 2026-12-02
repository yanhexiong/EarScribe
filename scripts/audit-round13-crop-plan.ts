/** Plan targeted same-line crop evidence from saved real observations; no model calls. */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planSubtitleCropObservations } from '../packages/materials/src/subtitle-crop-voting.js';
const [framesPath, transcriptPath, crops, output] = process.argv.slice(2);
if (!framesPath || !transcriptPath || !crops || !output)
  throw new Error('FRAMES TRANSCRIPT CROPS OUTPUT required');
const frames = JSON.parse(await readFile(framesPath, 'utf8'));
const cues = JSON.parse(await readFile(transcriptPath, 'utf8')).cues;
const selected = new Map(
  planSubtitleCropObservations(cues, frames).map((atMs) => [
    atMs,
    { atMs, path: join(crops, `${atMs}.jpg`) },
  ]),
);
await writeFile(output, JSON.stringify([...selected.values()], null, 2));
console.log(JSON.stringify({ selected: selected.size }));
