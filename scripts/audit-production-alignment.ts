/** Run the production DTW adapter and boundary policy on a supplied real transcript/audio. */
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDefaultTextParser,
  createEchogardenAligner,
  acousticRangeFitsSubtitle,
  protectAlignmentBoundaries,
} from '@listening/materials';
import { probe } from '@listening/runtime';
const { values } = parseArgs({
  options: {
    audio: { type: 'string' },
    transcript: { type: 'string' },
    output: { type: 'string' },
  },
});
if (!values.audio || !values.transcript || !values.output)
  throw new Error('--audio WAV --transcript JSON --output DIR');
const { sentences } = JSON.parse(await readFile(values.transcript, 'utf8'));
const durationMs = await probe(values.audio);
const text = sentences.map((s: any) => s.text).join('\n\n');
const document = await createDefaultTextParser().parse({ format: 'text', content: text });
let offset = 0;
document.segments = sentences.map((s: any, i: number) => {
  const startOffset = offset;
  offset += s.text.length + 2;
  return {
    ...document.segments[0],
    id: 'subtitle-' + i,
    ordinal: i,
    text: s.text,
    startOffset,
    endOffset: startOffset + s.text.length,
    timeStartMs: s.startMs,
    timeEndMs: s.endMs,
  };
});
const scratch = await mkdtemp(join(tmpdir(), 'listening-align-round3-'));
await mkdir(values.output, { recursive: true });
try {
  const tick = performance.now();
  const result = await createEchogardenAligner({ dataDir: scratch, timeoutMs: 15 * 60000 }).align({
    document,
    audioPath: values.audio,
    audio: { durationMs },
  });
  const seconds = (performance.now() - tick) / 1000;
  const ranges = document.segments.map((s, i) => {
    const a = result.segments[i];
    const words = result.words.filter(
      (w) => w.sourceStartOffset >= s.startOffset && w.sourceEndOffset <= s.endOffset,
    );
    const complete =
      words.length > 0 &&
      [words[0]!, words.at(-1)!].every(
        (w) =>
          w.status !== 'unmatched' &&
          w.timeStartMs != null &&
          w.timeEndMs != null &&
          w.timeEndMs > w.timeStartMs,
      );
    const candidate =
      a?.timeStartMs != null && a.timeEndMs != null
        ? { startMs: a.timeStartMs, endMs: a.timeEndMs }
        : null;
    const valid =
      complete &&
      candidate &&
      ['aligned', 'needs_review'].includes(a.status) &&
      candidate.startMs >= 0 &&
      candidate.endMs > candidate.startMs &&
      candidate.endMs <= durationMs &&
      acousticRangeFitsSubtitle(candidate, {
        startMs: sentences[i].startMs,
        endMs: sentences[i].endMs,
      });
    return {
      ...(valid ? candidate : { startMs: sentences[i].startMs, endMs: sentences[i].endMs }),
      fallback: !valid,
    };
  });
  const report = {
    seconds,
    sentenceCount: sentences.length,
    sourceWords: result.sourceWordCount,
    matchedWords: result.matchedWordCount,
    fallbacks: ranges.filter((r) => r.fallback).length,
    ranges,
    protectedRanges: protectAlignmentBoundaries(ranges, durationMs, { startMs: 80, endMs: 120 }),
  };
  await writeFile(join(values.output, 'alignment.json'), JSON.stringify(result, null, 2));
  await writeFile(join(values.output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, ranges: undefined, protectedRanges: undefined }));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
