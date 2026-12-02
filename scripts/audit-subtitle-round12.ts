import { readFile, writeFile } from 'node:fs/promises';
import {
  cleanLocalSubtitleFrames,
  observationAnalysis,
  mergeLocalSubtitleFrames,
  deduplicateSubtitleCues,
  voteSubtitleWords,
  segmentSubtitleCues,
} from '@listening/materials';
import { normalizeSubtitleObservations } from '../packages/materials/src/subtitle-observation-normalization.js';
const [input, output, duration = '590557', mode = 'normalize'] = process.argv.slice(2);
const frames = JSON.parse(await readFile(input!, 'utf8'));
const clean = cleanLocalSubtitleFrames(frames);
const normal =
  mode === 'normalize'
    ? normalizeSubtitleObservations(clean.frames)
    : { frames: clean.frames, changes: [] };
const merged = mergeLocalSubtitleFrames(normal.frames, 250, Number(duration));
const dedup = deduplicateSubtitleCues(merged.cues);
const voted = voteSubtitleWords(dedup.cues, normal.frames);
const sentences = segmentSubtitleCues(voted.cues, 'sentence', {
  splitOnCommas: true,
  maxSentenceWords: 25,
});
await writeFile(
  output!,
  JSON.stringify(
    {
      durationMs: Number(duration),
      independentObservations: voted.cues.map(
        (c) =>
          new Set(
            frames
              .filter(
                (f: any) =>
                  c.startMs <= f.atMs &&
                  f.atMs < c.endMs &&
                  (f.recognitionAtMs ?? f.atMs) === f.atMs,
              )
              .map((f: any) => f.atMs),
          ).size,
      ),
      reliableObservations: observationAnalysis(frames, Number(duration)).observations.map(
        (o) => o.length,
      ),
      sentences,
      cues: voted.cues,
      wordVotes: voted.changes,
      normalizations: normal.changes,
      repairs: merged.repairs,
      dedup: dedup.changes,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    cues: voted.cues.length,
    sentences: sentences.length,
    normalizations: normal.changes.length,
  }),
);
