import { runtimeRecordDecoders } from '@listening/runtime';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime, type StoredMedia } from '@listening/runtime';
import { JobRunner } from '../apps/worker/src/runner.js';
const dir = await mkdtemp(join(tmpdir(), 'listening-sources-'));
const runtime = await createRuntime(dir);
try {
  const runner = new JobRunner(runtime);
  for (const source of [
    { sourceId: 'elllo', sourceItemId: 'https://www.elllo.org/english/Mixer126/T150-Badhabit.htm' },
    { sourceId: 'elllo', sourceItemId: 'https://www.elllo.org/english/Mixers/T096-Dancing.htm' },
    {
      sourceId: 'british_council_podcasts',
      sourceItemId:
        'https://learnenglish.britishcouncil.org/free-resources/general/audio-series/podcasts/s4/episode-03',
    },
  ]) {
    const job = runtime.jobs.enqueue('source_import', source);
    await runner.runOnce();
    const result = runtime.jobs.get(job.id)!;
    if (!['succeeded', 'needs_review'].includes(result.status))
      throw new Error(`${source.sourceId}: ${result.status}: ${result.error ?? result.stage}`);
    const output = result.output as { materialId: string };
    const detail = runtime.app.getMaterialDetail(output.materialId);
    const media = runtime.store.get('media', detail.material.mediaId!, runtimeRecordDecoders.media);
    console.log(
      JSON.stringify({
        source: source.sourceId,
        title: detail.material.title,
        status: result.status,
        audioBytes: media?.size,
        audioDurationMs: media?.durationMs,
        textLength: detail.revision?.correctedText.length,
        segments: detail.segments.length,
        untimedSegments: detail.segments.filter((s) => s.timeStartMs === null).length,
      }),
    );
  }
} finally {
  runtime.store.close();
  await rm(dir, { recursive: true, force: true });
}
