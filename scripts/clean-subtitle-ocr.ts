import { readFile, writeFile } from 'node:fs/promises';
import {
  cleanLocalSubtitleFrames,
  mergeLocalSubtitleFrames,
} from '../packages/materials/src/subtitle-cleanup.js';
import { segmentSubtitleCues } from '@listening/materials';
const [input, output, durationArg = '590557'] = process.argv.slice(2);
if (!input || !output)
  throw new Error('Usage: tsx scripts/clean-subtitle-ocr.ts FRAMES.json OUTPUT.json [DURATION_MS]');
const raw = JSON.parse(await readFile(input, 'utf8'));
const cleaned = cleanLocalSubtitleFrames(raw);
const { cues, mergedVariants, repairs } = mergeLocalSubtitleFrames(
  cleaned.frames,
  250,
  Number(durationArg),
);
const sentences = segmentSubtitleCues(cues, 'sentence', {
  splitOnCommas: true,
  maxSentenceWords: 25,
});
await writeFile(
  output,
  JSON.stringify(
    {
      durationMs: Number(durationArg),
      source: 'local EN OCR + geometry cleanup; NOT acoustic truth',
      sentences,
      cues,
      cleanup: {
        mergedVariants,
        repairs,
        dominantHeight: cleaned.dominantHeight,
        removed: cleaned.removed,
      },
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    sentences: sentences.length,
    words: sentences.reduce((n, s) => n + s.text.split(/\s+/).length, 0),
    cues: cues.length,
    removed: cleaned.removed.length,
    dominantHeight: cleaned.dominantHeight,
  }),
);
