import { runtimeRecordDecoders } from '@listening/runtime';
/** Read only an explicitly supplied scratch database; compare saved boundaries with stored CTC. */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRuntime, materialRevision } from '@listening/runtime';
import { deriveSegmentTimings, type AudioTextAlignmentResult } from '@listening/materials';
const [dir, folder] = process.argv.slice(2);
if (!dir || !folder || resolve(dir).includes('/.local/share/listening'))
  throw new Error('SCRATCH_DATA OUTPUT required');
const task = JSON.parse(await readFile(join(folder, 'task.json'), 'utf8'));
const runtime = await createRuntime(dir);
try {
  const revision = materialRevision(runtime, task.input.materialId, task.output.revisionId);
  const alignment = runtime.store.get(
    'alignments',
    task.output.revisionId,
    runtimeRecordDecoders.alignments,
  )!;
  if (!alignment) throw new Error('Stored acoustic alignment missing');
  const ranges = alignment.segments.map((s) => ({
    startMs: s.timeStartMs!,
    endMs: s.timeEndMs!,
    fallback: s.timeStartMs == null || s.timeEndMs == null,
  }));
  const durationMs = runtime.app.getMaterialDetail(task.input.materialId).material.durationMs!;
  const derived = deriveSegmentTimings(ranges, durationMs, { startMs: 80, endMs: 120 });
  const mismatches = revision.segments.flatMap((s, i) =>
    ['timeStartMs', 'timeEndMs', 'playbackStartMs', 'playbackEndMs'].flatMap((k) =>
      (s as any)[k] !== (derived[i] as any)[k]
        ? [{ sentence: i, field: k, saved: (s as any)[k], expected: (derived[i] as any)[k] }]
        : [],
    ),
  );
  const report = {
    engine: alignment.provider,
    ranges,
    playbackRanges: derived.map((r, i) => ({
      startMs: r.playbackStartMs ?? r.timeStartMs,
      endMs: r.playbackEndMs ?? r.timeEndMs,
      fallback: r.needsReview || ranges[i]!.fallback,
    })),
    confidenceRows: alignment.segments.map((s, i) => ({
      sentence: i,
      confidence: s.confidence,
      needsListeningReview: s.evidence.includes('listening_review_recommended'),
      evidence: s.evidence,
    })),
  };
  await writeFile(join(folder, 'alignment.json'), JSON.stringify(alignment));
  await writeFile(join(folder, 'alignment-report.json'), JSON.stringify(report, null, 2));
  await writeFile(
    join(folder, 'transcript.json'),
    JSON.stringify(
      {
        durationMs,
        sentences: revision.segments.map((s) => ({
          text: s.text,
          startMs: s.timeStartMs,
          endMs: s.timeEndMs,
        })),
      },
      null,
      2,
    ),
  );
  await writeFile(
    join(folder, 'persistence.json'),
    JSON.stringify({ sentences: revision.segments.length, checkedFields: 4, mismatches }, null, 2),
  );
  console.log(
    JSON.stringify({ sentences: revision.segments.length, mismatches: mismatches.length }),
  );
  if (mismatches.length)
    throw new Error('Persisted boundaries differ from CTC; see persistence.json');
} finally {
  runtime.store.close();
}
