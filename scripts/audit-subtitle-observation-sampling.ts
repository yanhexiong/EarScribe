/** Saved-frame planning or live recognition of every observation; no configured model APIs. */
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import { RapidOcrEngine, classifyOcrLines } from '../packages/runtime/src/subtitle-ocr.js';
import {
  supplementSubtitleObservations,
  observationAnalysis,
} from '../packages/materials/src/subtitle-observation-sampling.js';
import { voteSubtitleWords, segmentSubtitleCues } from '@listening/materials';
import {
  planSubtitleCropObservations,
  supplementCropWords,
} from '../packages/materials/src/subtitle-crop-voting.js';
const [input, crops, video, output, duration = '590557', python, mode] = process.argv.slice(2);
if (!input || !crops || !video || !output || !python)
  throw new Error('FRAMES CROPS VIDEO OUTPUT DURATION PYTHON [live]');
process.env.LISTENING_OCR_PYTHON = python;
const raw = JSON.parse(await readFile(input, 'utf8')).filter((f: any) => !f.observationOnly);
const groups = new Map<number, number[]>();
raw.forEach((f: any, i: number) => {
  const id = f.visualGroupStartMs ?? f.atMs;
  const g = groups.get(id) ?? [];
  g.push(i);
  groups.set(id, g);
});
const selected = [...new Set([...groups.values()].flatMap((g) => [g[0]!, g.at(-1)!]))].sort(
  (a, b) => a - b,
);
function seedFrames() {
  let cursor = 0;
  return raw.map((f: any, i: number) => {
    while (cursor + 1 < selected.length && selected[cursor + 1]! <= i) cursor++;
    const k = selected[cursor]!;
    return {
      ...raw[k],
      atMs: f.atMs,
      recognitionAtMs: raw[k].atMs,
      visualGroupStartMs: f.visualGroupStartMs,
    };
  });
}
await mkdir(output, { recursive: true });
const engine = new RapidOcrEngine();
let extraSeconds = 0,
  extractionSeconds = 0;
const actual: any[] = [];
const recognitionTimings: { atMs: number; visualGroupStartMs: number; seconds: number }[] = [];
const started = performance.now();
const recognize = async (r: { atMs: number; visualGroupStartMs: number }) => {
  const path = join(r.atMs % 250 === 0 ? crops : output, `${r.atMs}.jpg`);
  let start = performance.now();
  try {
    await access(path);
  } catch {
    await promisify(execFile)(ffmpeg.path, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-y',
      '-threads',
      '2',
      '-ss',
      String(r.atMs / 1000),
      '-i',
      video,
      '-vf',
      "crop=iw*0.92:ih*0.0625:iw*0.04:ih*0.9375,scale='min(1280,iw)':-2",
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-q:v',
      '3',
      path,
    ]);
  }
  extractionSeconds += (performance.now() - start) / 1000;
  start = performance.now();
  const lines = classifyOcrLines(await engine.recognize(path), 'english', true);
  const seconds = (performance.now() - start) / 1000;
  extraSeconds += seconds;
  recognitionTimings.push({ ...r, seconds });
  const frame = { ...r, recognitionAtMs: r.atMs, cropUrl: null, lines };
  actual.push(frame);
  if (actual.length % 100 === 0) console.log(JSON.stringify({ recognized: actual.length }));
  return frame;
};
try {
  if (mode === 'live')
    for (const index of selected)
      raw[index] = await recognize({
        atMs: raw[index].atMs,
        visualGroupStartMs: raw[index].visualGroupStartMs,
      });
  const seedProfile = engine.getProfile();
  const seeded = seedFrames();
  const weakGroups = new Set(
    [...groups.keys()].filter(
      (id) =>
        !selected.some(
          (i) =>
            raw[i].visualGroupStartMs === id &&
            raw[i].lines.some((l: any) => l.kept && l.language === 'en' && l.confidence >= 0.8),
        ),
    ),
  );
  const result = await supplementSubtitleObservations(
    seeded,
    Number(duration),
    async (requests) => {
      const out = [];
      for (const r of requests) {
        if (r.atMs % 250 === 0 && mode !== 'live') out.push({ ...raw[r.atMs / 250], atMs: r.atMs });
        else out.push(await recognize(r));
      }
      return out;
    },
  );
  const analysis = observationAnalysis(result.frames, Number(duration));
  const voted = voteSubtitleWords(analysis.cues, analysis.clean.frames);
  const supplementalProfile = engine.getProfile();
  const cropObservations = [];
  const cropStarted = performance.now();
  for (const atMs of planSubtitleCropObservations(voted.cues, result.frames)) {
    cropObservations.push({
      atMs,
      words: await engine.recognizeCropWords(join(crops, `${atMs}.jpg`)),
    });
  }
  const cropSeconds = (performance.now() - cropStarted) / 1000;
  const cropVotes = supplementCropWords(voted.cues, analysis.clean.frames, cropObservations);
  const sentences = segmentSubtitleCues(cropVotes.cues, 'sentence', {
    splitOnCommas: true,
    maxSentenceWords: 25,
  });
  await writeFile(join(output, 'frames.json'), JSON.stringify(result.frames));
  await writeFile(
    join(output, 'text.json'),
    JSON.stringify(
      {
        durationMs: Number(duration),
        cues: cropVotes.cues,
        sentences,
        normalizations: analysis.clean.changes,
        wordVotes: voted.changes,
        cropVotes: cropVotes.changes,
      },
      null,
      2,
    ),
  );
  await writeFile(
    join(output, 'sampling.json'),
    JSON.stringify(
      {
        mode: mode === 'live' ? 'live_local_recognition' : 'saved_grid_with_live_subgrid',
        profile: engine.getProfile(),
        seedProfile,
        supplementalProfile,
        timingBreakdown: {
          seedSeconds: recognitionTimings
            .filter((t) => selected.some((i) => raw[i].atMs === t.atMs))
            .reduce((n, t) => n + t.seconds, 0),
          weakGroupSupplementFrames: result.requests.filter((r) =>
            weakGroups.has(r.visualGroupStartMs),
          ).length,
          weakGroupSupplementSeconds: recognitionTimings
            .filter(
              (t) =>
                weakGroups.has(t.visualGroupStartMs) &&
                result.requests.some((r) => r.atMs === t.atMs),
            )
            .reduce((n, t) => n + t.seconds, 0),
          captionSupplementFrames: result.requests.filter(
            (r) => !weakGroups.has(r.visualGroupStartMs),
          ).length,
          captionSupplementSeconds: recognitionTimings
            .filter(
              (t) =>
                !weakGroups.has(t.visualGroupStartMs) &&
                result.requests.some((r) => r.atMs === t.atMs),
            )
            .reduce((n, t) => n + t.seconds, 0),
        },
        cropSeconds,
        cropObservations,
        wallSeconds: (performance.now() - started) / 1000,
        seedCount: selected.length,
        additional: result.requests.length,
        requests: result.requests,
        counts: result.counts,
        insufficient: result.insufficient,
        actualObservations: actual,
        actualSubgrid: actual.filter((f) => f.atMs % 250 !== 0),
        recognitionSeconds: extraSeconds,
        extraSeconds,
        extractionSeconds,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      seed: selected.length,
      additional: result.requests.length,
      subgrid: actual.filter((f) => f.atMs % 250 !== 0).length,
      insufficient: result.insufficient.length,
      cues: voted.cues.length,
    }),
  );
} finally {
  engine.close();
}
