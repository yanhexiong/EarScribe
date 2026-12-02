/** Reconstruct known text and original subtitle anchors without using acoustic output as an input. */
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { mergeSubtitleFrames, segmentSubtitleCues } from '@listening/materials';
const { values } = parseArgs({
  options: {
    frames: { type: 'string' },
    output: { type: 'string' },
    duration: { type: 'string', default: '590557' },
  },
});
if (!values.frames || !values.output) throw new Error('--frames JSON --output JSON');
const frames = JSON.parse(await readFile(values.frames, 'utf8'));
const sentences = segmentSubtitleCues(
  mergeSubtitleFrames(frames, 250, Number(values.duration)),
  'sentence',
  { splitOnCommas: true, maxSentenceWords: 25 },
);
await writeFile(
  values.output,
  JSON.stringify(
    {
      source: 'public subtitles; NOT acoustic truth',
      durationMs: Number(values.duration),
      sentences,
    },
    null,
    2,
  ),
);
