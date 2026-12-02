import { readFile, writeFile } from 'node:fs/promises';
import { cleanLocalSubtitleFrames } from '@listening/materials';
import { supplementCropWords } from '../packages/materials/src/subtitle-crop-voting.js';
const [normalPath, transcriptPath, cropPath, out] = process.argv.slice(2);
const normal = cleanLocalSubtitleFrames(JSON.parse(await readFile(normalPath!, 'utf8'))).frames;
const transcript = JSON.parse(await readFile(transcriptPath!, 'utf8'));
const crop = JSON.parse(await readFile(cropPath!, 'utf8'));
const result = supplementCropWords(transcript.cues, normal, crop.observations);
await writeFile(
  out!,
  JSON.stringify(
    { ...result, seconds: crop.seconds, peakMiB: crop.peakMiB, images: crop.observations.length },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    changes: result.changes,
    rejected: result.rejected.length,
    seconds: crop.seconds,
  }),
);
