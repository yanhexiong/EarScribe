import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SubtitleChangeDetector,
  SUBTITLE_KEYFRAME_ALGORITHM,
} from '../packages/runtime/src/subtitle-keyframes.js';
const { values } = parseArgs({
  options: {
    crops: { type: 'string' },
    baseline: { type: 'string' },
    'plan-only': { type: 'boolean' },
    output: { type: 'string' },
    threshold: { type: 'string', default: '.03' },
    'max-reuse-ms': { type: 'string', default: '0' },
  },
});
if (!values.crops || (!values.baseline && !values['plan-only']) || !values.output)
  throw new Error('--crops DIR --baseline FRAMES.json --output JSON');
const manifest = JSON.parse(await readFile(join(values.crops, 'manifest.json'), 'utf8'));
const frames =
  values.baseline && !values['plan-only']
    ? JSON.parse(await readFile(values.baseline, 'utf8'))
    : [];
const detector = new SubtitleChangeDetector(Number(values.threshold));
const maxReuseMs = Number(values['max-reuse-ms']);
if (!Number.isFinite(maxReuseMs) || maxReuseMs < 0) throw new Error('Invalid --max-reuse-ms');
const keyframes: number[] = [],
  mapping: number[] = [];
const start = performance.now();
for (let i = 0; i < manifest.total; i++) {
  const changed = detector.accept(await readFile(join(values.crops, i * 250 + '.jpg'))).changed;
  if (changed || (maxReuseMs > 0 && (i - keyframes.at(-1)!) * 250 >= maxReuseMs)) keyframes.push(i);
  mapping.push(keyframes.at(-1)!);
}
const normalize = (f: any) =>
  f.lines
    .filter((l: any) => l.kept)
    .map((l: any) => l.text)
    .join(' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
const changes = frames.flatMap((f: any, i: number) =>
  i && normalize(f) !== normalize(frames[i - 1]) ? [i] : [],
);
const missed = changes.filter((i: number) => mapping[i] !== i);
const differing = frames.flatMap((f: any, i: number) =>
  normalize(f) !== normalize(frames[mapping[i]!]) ? [i] : [],
);
const errors = changes.map((i: number) =>
  mapping[i] === i ? 0 : ((keyframes.find((k) => k > i) ?? manifest.total) - i) * 250,
);
const report = {
  algorithm: SUBTITLE_KEYFRAME_ALGORITHM,
  threshold: values.threshold,
  maxReuseMs,
  totalFrames: manifest.total,
  keyframes: keyframes.length,
  reduction: 1 - keyframes.length / manifest.total,
  comparisonAvailable: frames.length > 0,
  baselineFrames: frames.length,
  baselineChanges: changes.length,
  missedChanges: frames.length ? missed.length : null,
  missedTimesMs: missed.map((i: number) => i * 250),
  differingFrames: frames.length ? differing.length : null,
  maxChangeDelayMs: frames.length ? Math.max(0, ...errors) : null,
  selectionMs: performance.now() - start,
  keyframeIndexes: keyframes,
  mapping,
};
await writeFile(values.output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, keyframeIndexes: undefined, mapping: undefined }));
