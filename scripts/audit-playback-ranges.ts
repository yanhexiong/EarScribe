/** Recompute playback with the actual production rule; no media/model/API call. */
import { readFile, writeFile } from 'node:fs/promises';
import { deriveSegmentTimings } from '@listening/materials';
const [referenceFile, transcriptFile, output, ...candidateFiles] = process.argv.slice(2);
if (!referenceFile || !transcriptFile || !output)
  throw new Error(
    'Usage: tsx scripts/audit-playback-ranges.ts ROUND4.json TRANSCRIPT.json OUT.json [CTC.json ...]',
  );
const reference = JSON.parse(await readFile(referenceFile, 'utf8'));
const doc = JSON.parse(await readFile(transcriptFile, 'utf8'));
const candidates: Record<string, any> = {};
for (const [name, value] of Object.entries(reference.scores) as [string, any][])
  if (!name.includes('protected')) candidates[name] = { ranges: value.ranges };
candidates.subtitle = {
  ranges: doc.sentences.map((s: any) => ({ startMs: s.startMs, endMs: s.endMs, fallback: true })),
};
for (const file of candidateFiles) {
  const candidate = JSON.parse(await readFile(file, 'utf8'));
  const name = file.split('/').at(-1)!.replace('.json', '');
  if (candidate.ranges) candidates[name] = candidate;
  else {
    const tracks = candidate.regions
      ? { [name]: { regions: candidate.regions } }
      : candidate.speech;
    for (const [track, data] of Object.entries(tracks) as [string, any][]) {
      const ranges = doc.sentences.map((s: any) => {
        const starts = data.regions.filter((r: any) => Math.abs(r.startMs - s.startMs) <= 1000);
        const ends = data.regions.filter((r: any) => Math.abs(r.endMs - s.endMs) <= 1000);
        const startMs = starts.length === 1 ? starts[0].startMs : s.startMs;
        const endMs = ends.length === 1 ? ends[0].endMs : s.endMs;
        return endMs > startMs
          ? { startMs, endMs, fallback: starts.length !== 1 || ends.length !== 1 }
          : { startMs: s.startMs, endMs: s.endMs, fallback: true };
      });
      candidates['vad-' + track] = { ranges };
      if (candidate.regions)
        candidates['dtw-vad-hybrid'] = {
          ranges: reference.scores['dtw-original'].ranges.map((r: any, i: number) =>
            r.fallback ? ranges[i] : r,
          ),
        };
    }
  }
}
const scored = Object.fromEntries(
  Object.entries(candidates).map(([name, candidate]) => {
    const timings = deriveSegmentTimings(candidate.ranges, doc.durationMs, {
      startMs: 80,
      endMs: 120,
    });
    return [
      name,
      {
        ...candidate,
        editorRanges: timings.map((s) => ({ startMs: s.timeStartMs, endMs: s.timeEndMs })),
        ranges: timings.map((s, i) => ({
          startMs: s.playbackStartMs ?? s.timeStartMs,
          endMs: s.playbackEndMs ?? s.timeEndMs,
          fallback: candidate.ranges[i].fallback || s.needsReview,
          invalidAcousticOverlap: s.needsReview,
        })),
      },
    ];
  }),
);
await writeFile(
  output,
  JSON.stringify({ durationMs: doc.durationMs, candidates: scored }, null, 2),
);
