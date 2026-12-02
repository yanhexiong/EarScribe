/** Exercise the actual production adapter and playback rules, isolated from user state. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createDefaultTextParser,
  createEnglishCtcAligner,
  deriveSegmentTimings,
} from '@listening/materials';
const [audio, transcript, output, cache, python, phase] = process.argv.slice(2);
if (!audio || !transcript || !output || !cache || !python)
  throw new Error('AUDIO TRANSCRIPT OUT MODEL_CACHE PYTHON [PHASE_FILE]');
const doc = JSON.parse(await readFile(transcript, 'utf8'));
const text = doc.sentences.map((s: any) => s.text).join('\n\n');
const document = await createDefaultTextParser().parse({ format: 'text', content: text });
let offset = 0;
document.segments = doc.sentences.map((s: any, i: number) => {
  const start = offset;
  offset += s.text.length + 2;
  return {
    ...document.segments[0],
    id: 'sentence-' + i,
    ordinal: i,
    text: s.text,
    startOffset: start,
    endOffset: start + s.text.length,
    timeStartMs: s.startMs,
    timeEndMs: s.endMs,
  };
});
await mkdir(output, { recursive: true });
await writeFile(join(output, 'input.json'), JSON.stringify(doc));
const started = performance.now();
let coreSeconds: number | undefined;
const result = await createEnglishCtcAligner({
  dataDir: output,
  cacheDir: cache,
  python,
  modelSha256: process.env.CTC_AUDIT_SHA256,
  normalizeInput:
    process.env.CTC_AUDIT_NORMALIZE == null
      ? undefined
      : process.env.CTC_AUDIT_NORMALIZE === 'true',
  crossCheck: process.env.CTC_AUDIT_CROSS_CHECK === 'true',
  vadReview: process.env.CTC_AUDIT_VAD === 'true',
}).align({
  document,
  audioPath: audio,
  audio: { durationMs: Math.ceil(doc.durationMs) },
  onProgress: (p) => {
    if (p.label.startsWith('交叉检查')) {
      coreSeconds = (performance.now() - started) / 1000;
      if (phase) void writeFile(phase, 'dtw');
    }
  },
});
const ranges = result.segments.map((s: any) => ({
  startMs: s.timeStartMs,
  endMs: s.timeEndMs,
  fallback: s.timeStartMs == null || s.timeEndMs == null,
}));
const timings = deriveSegmentTimings(ranges, doc.durationMs, { startMs: 80, endMs: 120 });
const report = {
  engine: result.provider,
  coreSeconds,
  seconds: (performance.now() - started) / 1000,
  ranges,
  playbackRanges: timings.map((t, i) => ({
    startMs: t.playbackStartMs ?? t.timeStartMs,
    endMs: t.playbackEndMs ?? t.timeEndMs,
    fallback: ranges[i]!.fallback || t.needsReview,
  })),
  confidenceRows: result.segments.map((s, i) => ({
    sentence: i,
    confidence: s.confidence,
    needsListeningReview: s.evidence.includes('listening_review_recommended'),
    evidence: s.evidence,
  })),
  warnings: result.warnings,
};
await writeFile(join(output, 'alignment.json'), JSON.stringify(result, null, 2));
await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify({
    engine: report.engine,
    coreSeconds,
    seconds: report.seconds,
    sentences: ranges.length,
    warnings: report.warnings,
  }),
);
