/** Real local alignment audit. Candidate/model times are NEVER scored as human ground truth. */
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDefaultTextParser,
  createEchogardenAligner,
  mergeSubtitleFrames,
  segmentSubtitleCues,
  protectAlignmentBoundaries,
  acousticRangeFitsSubtitle,
} from '@listening/materials';
import { probe, runTool } from '@listening/runtime';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import type { SubtitleOcrPreviewFrame } from '@listening/contracts';
const { values } = parseArgs({
  options: {
    audio: { type: 'string' },
    frames: { type: 'string' },
    output: { type: 'string' },
    references: { type: 'string' },
    alignment: { type: 'string' },
  },
});
if (!values.audio || !values.frames || !values.output)
  throw new Error(
    'Usage: --audio AUDIO --frames OCR_FRAMES.json --output DIR [--references VERIFIED.json] [--alignment SAVED.json]',
  );
await mkdir(values.output, { recursive: true });
const audio = values.audio,
  out = values.output;
const frames: SubtitleOcrPreviewFrame[] = JSON.parse(await readFile(values.frames, 'utf8'));
const durationMs = await probe(audio);
const step = frames[1]!.atMs - frames[0]!.atMs;
const started = performance.now();
const cues = mergeSubtitleFrames(frames, step, durationMs);
const sentences = segmentSubtitleCues(cues, 'sentence', {
  splitOnCommas: true,
  maxSentenceWords: 25,
});
const mergeMs = performance.now() - started;
const text = sentences.map((s) => s.text).join('\n\n');
const document = await createDefaultTextParser().parse({ format: 'text', content: text });
let offset = 0;
document.segments = sentences.map((s, i) => {
  const startOffset = offset;
  offset += s.text.length + 2;
  return {
    ...document.segments[0]!,
    id: `subtitle-${i}`,
    ordinal: i,
    text: s.text,
    startOffset,
    endOffset: startOffset + s.text.length,
    timeStartMs: s.startMs,
    timeEndMs: s.endMs,
  };
});
const startAlign = performance.now();
const alignment = values.alignment
  ? JSON.parse(await readFile(values.alignment, 'utf8'))
  : await createEchogardenAligner({
      dataDir: await mkdtemp(join(tmpdir(), 'listening-align-audit-')),
      timeoutMs: 15 * 60000,
    }).align({
      document,
      audioPath: audio,
      audio: { durationMs },
      onProgress: (p) => console.error(p.label, p.status),
    });
const alignMs = values.alignment ? null : performance.now() - startAlign;
await writeFile(join(out, 'alignment.json'), JSON.stringify(alignment, null, 2));
const before = sentences.map((s, i) => {
  const segment = document.segments[i]!;
  const candidate = alignment.segments[i];
  const words = alignment.words.filter(
    (w: { sourceStartOffset: number; sourceEndOffset: number }) =>
      w.sourceStartOffset >= segment.startOffset && w.sourceEndOffset <= segment.endOffset,
  );
  const complete =
    !words.length ||
    [words[0], words.at(-1)].every(
      (w) => w.status !== 'unmatched' && w.timeStartMs !== null && w.timeEndMs > w.timeStartMs,
    );
  const valid =
    candidate &&
    complete &&
    ['aligned', 'needs_review'].includes(candidate.status) &&
    Number.isFinite(candidate.timeStartMs) &&
    Number.isFinite(candidate.timeEndMs) &&
    candidate.timeStartMs >= 0 &&
    candidate.timeEndMs > candidate.timeStartMs &&
    candidate.timeEndMs <= durationMs;
  return {
    startMs: valid ? candidate.timeStartMs : s.startMs,
    endMs: valid ? candidate.timeEndMs : s.endMs,
    fallback: !valid,
  };
});
const guarded = before.map((r, i) =>
  acousticRangeFitsSubtitle(r, { startMs: sentences[i]!.startMs, endMs: sentences[i]!.endMs })
    ? r
    : { startMs: sentences[i]!.startMs, endMs: sentences[i]!.endMs, fallback: true },
);
const after = protectAlignmentBoundaries(guarded, durationMs, { startMs: 80, endMs: 120 });
const candidates = Array.from({ length: Math.min(30, sentences.length) }, (_, i) =>
  Math.round((i * (sentences.length - 1)) / 29),
).map((index) => ({
  index,
  text: sentences[index]!.text,
  subtitle: { startMs: sentences[index]!.startMs, endMs: sentences[index]!.endMs },
  before: before[index],
  after: after[index],
  manual: { startMs: null, endMs: null, precisionMs: null, verifiedBy: null, tags: [] },
}));
await writeFile(
  join(out, 'annotation-candidates.json'),
  JSON.stringify(
    {
      status: 'pending_human_audio_annotation',
      source: 'BV1ceYR65ERT',
      warning:
        'OCR text and all automatic timing require independent human verification; not ground truth.',
      candidates,
    },
    null,
    2,
  ),
);
let scores: unknown = null;
if (values.references) {
  const refs = JSON.parse(await readFile(values.references, 'utf8'));
  if (
    refs.status !== 'human_verified' ||
    !Array.isArray(refs.candidates) ||
    refs.candidates.length < 30
  )
    throw new Error('Need >=30 independently human-verified annotations');
  const rows = refs.candidates.map((r: (typeof candidates)[number]) => {
    const m = r.manual as unknown as {
      startMs: number;
      endMs: number;
      precisionMs: number;
      verifiedBy: string;
    };
    if (
      !m.verifiedBy ||
      !(m.precisionMs > 0 && m.precisionMs <= 50) ||
      !Number.isFinite(m.startMs) ||
      !Number.isFinite(m.endMs) ||
      m.endMs <= m.startMs ||
      sentences[r.index]?.text !== r.text
    )
      throw new Error('Invalid or mismatched human reference');
    const error = (p: { startMs: number; endMs: number }) => ({
      startErrorMs: p.startMs - m.startMs,
      endErrorMs: p.endMs - m.endMs,
      headCut: p.startMs > m.startMs,
      tailCut: p.endMs < m.endMs,
    });
    return {
      index: r.index,
      text: r.text,
      before: error(before[r.index]!),
      after: error(after[r.index]!),
    };
  });
  const percentile = (v: number[], q: number) =>
    [...v].sort((a, b) => a - b)[Math.ceil(q * v.length) - 1];
  scores = {
    rows,
    summary: Object.fromEntries(
      ['before', 'after'].map((key) => {
        const errors = rows.map((r: Record<string, any>) => r[key]);
        return [
          key,
          {
            headCuts: errors.filter((e: any) => e.headCut).length,
            tailCuts: errors.filter((e: any) => e.tailCut).length,
            medianAbsMs: percentile(
              errors.flatMap((e: any) => [Math.abs(e.startErrorMs), Math.abs(e.endErrorMs)]),
              0.5,
            ),
            p95AbsMs: percentile(
              errors.flatMap((e: any) => [Math.abs(e.startErrorMs), Math.abs(e.endErrorMs)]),
              0.95,
            ),
          },
        ];
      }),
    ),
  };
}
const report = {
  sourceAudioDurationMs: durationMs,
  cueCount: cues.length,
  sentenceCount: sentences.length,
  mergeMs,
  alignMs,
  fallbackCount: before.filter((r) => r.fallback).length,
  guardedFallbackCount: guarded.filter((r) => r.fallback).length,
  beforeOverlapCount: protectAlignmentBoundaries(before, durationMs, {
    startMs: 0,
    endMs: 0,
  }).filter((r) => r.overlap).length,
  overlappingSentences: after.filter((r) => r.overlap).length,
  humanReferenceStatus: scores ? 'provided' : 'missing',
  acceptance: scores ? 'see_scores' : 'NOT_VERIFIED',
  scores,
};
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
// A 10 ms waveform envelope helps the human labeler inspect boundaries; not automatic truth.
const pcm = join(out, 'waveform.f32');
await runTool(
  ffmpeg.path,
  ['-y', '-i', audio, '-ac', '1', '-ar', '16000', '-f', 'f32le', pcm],
  120000,
);
const bytes = await readFile(pcm);
const samples = new Float32Array(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
);
for (const item of candidates) {
  const start = Math.max(0, item.subtitle.startMs - 1000),
    end = Math.min(durationMs, item.subtitle.endMs + 1000);
  const peaks = [];
  for (let t = start; t < end; t += 10) {
    let p = 0;
    for (let j = Math.floor(t * 16); j < Math.min(samples.length, (t + 10) * 16); j++)
      p = Math.max(p, Math.abs(samples[j]!));
    peaks.push(p);
  }
  const points = peaks
    .map((p, i) => `${((i / peaks.length) * 1200).toFixed(2)},${(100 - p * 95).toFixed(2)}`)
    .join(' ');
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  await writeFile(
    join(out, `wave-${item.index}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="160"><rect width="1200" height="160" fill="white"/><polyline fill="none" stroke="black" points="${points}"/><text x="10" y="130">${start}–${end} ms; 10 ms envelope; unverified</text><text x="10" y="150">${escape(item.text)}</text></svg>`,
  );
}
console.log(JSON.stringify(report, null, 2));
