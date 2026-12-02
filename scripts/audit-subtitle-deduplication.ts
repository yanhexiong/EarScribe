import { readFile, writeFile } from 'node:fs/promises';
import {
  cleanLocalSubtitleFrames,
  voteSubtitleWords,
  mergeLocalSubtitleFrames,
  deduplicateSubtitleCues,
  segmentSubtitleCues,
} from '@listening/materials';
const [input, output, duration = '590557', gap = '750', similarity = '0.8'] = process.argv.slice(2);
const frames = JSON.parse(await readFile(input!, 'utf8'));
const local = mergeLocalSubtitleFrames(
  cleanLocalSubtitleFrames(frames).frames,
  250,
  Number(duration),
);
const result = deduplicateSubtitleCues(local.cues, {
  maxGapMs: Number(gap),
  similarity: Number(similarity),
  minOverlapWords: 4,
});
const voted = voteSubtitleWords(result.cues, cleanLocalSubtitleFrames(frames).frames);
const sentences = segmentSubtitleCues(voted.cues, 'sentence', {
  splitOnCommas: true,
  maxSentenceWords: 25,
});
await writeFile(
  output!,
  JSON.stringify(
    {
      durationMs: Number(duration),
      sentences,
      cues: voted.cues,
      wordVotes: voted.changes,
      changes: result.changes,
      oldCues: local.cues.length,
      inputCues: local.cues,
      counts: result.changes.reduce(
        (r, c) => ((r[c.reason] = (r[c.reason] ?? 0) + 1), r),
        {} as Record<string, number>,
      ),
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    sentences: sentences.length,
    cues: result.cues.length,
    changes: result.changes.length,
  }),
);
