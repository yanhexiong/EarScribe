/** User-invoked paid API acceptance. No credentials are read and no provider is called without --yes. */
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir, mkdtemp, rm, copyFile, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import {
  createRuntime,
  attachVideo,
  probe,
  videoFrame,
  videoFrameBatch,
  dataDirectory,
  createConfiguredSubtitleOcrEngine,
  ApiSubtitleOcrEngine,
  classifyOcrLines,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import { scoreOcrRows, type OcrAuditRow } from './lib/ocr-audit.js';
import { z } from 'zod';
import { meterImageRequests } from './lib/api-audit-meter.js';

export async function auditSubtitleApi(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      video: { type: 'string' },
      references: { type: 'string', default: 'scripts/fixtures/BV1ceYR65ERT-ocr.json' },
      output: { type: 'string', default: 'test-results/subtitle-api-audit' },
      'data-dir': { type: 'string' },
      yes: { type: 'boolean' },
      mock: { type: 'boolean' },
      'batch-size': { type: 'string', default: '1' },
    },
  });
  if (!values.video)
    throw new Error(
      'Usage: pnpm exec tsx scripts/audit-subtitle-ocr-api.ts --video VIDEO.mp4 [--references REFERENCES.json] [--yes | --mock]',
    );
  const batchSize = Number(values['batch-size']);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 8)
    throw new Error('--batch-size must be 1..8');
  const references = z
    .array(z.object({ second: z.number().nonnegative(), reference: z.string() }))
    .min(1)
    .max(1000)
    .parse(JSON.parse(await readFile(values.references!, 'utf8')));
  console.log(
    JSON.stringify({
      mode: values.mock ? 'MOCK_NOT_ACCURACY' : 'REAL_API',
      plannedImages: references.length,
      plannedRequests: Math.ceil(references.length / batchSize),
      batchSize,
      region: { left: 0.04, right: 0.96, top: 0.86, bottom: 1 },
      notice:
        'Batch size controls image grouping; batch time is amortized over its images. Remote calls may be billed. --yes authorizes reading the configured text provider and sending these crops; no key is logged.',
    }),
  );
  if (!values.yes && !values.mock) {
    console.log('Dry run only. Add --yes to send images; --mock runs an offline protocol test.');
    return;
  }
  await mkdir(values.output!, { recursive: true });
  await writeFile(
    join(values.output!, 'plan.json'),
    JSON.stringify(
      {
        plannedImages: references.length,
        plannedRequests: Math.ceil(references.length / batchSize),
        batchSize,
        mock: !!values.mock,
      },
      null,
      2,
    ),
    { flag: 'wx' },
  );
  const scratch = await mkdtemp(join(tmpdir(), 'listening-api-audit-'));
  const runtime = await createRuntime(scratch);
  const meter = meterImageRequests(join(values.output!, 'calls.json'), {
    images: references.length,
    requests: Math.ceil(references.length / batchSize),
  });
  let engine: SubtitleOcrEngine | undefined;
  let ordinal = 0;
  try {
    if (!values.mock) {
      await copyFile(
        join(values['data-dir'] ?? dataDirectory(), 'secrets.json'),
        join(scratch, 'secrets.json'),
      );
      await chmod(join(scratch, 'secrets.json'), 0o600);
    }
    engine = values.mock
      ? new ApiSubtitleOcrEngine(
          {
            kind: 'text',
            generateStructured: async (request) => ({
              data: {
                frames: request.images!.map((_, index) => ({
                  index,
                  englishLines: references[ordinal + index]!.reference
                    ? [references[ordinal + index]!.reference]
                    : [],
                  chineseLines: [],
                  backgroundLines: [],
                })),
              },
              model: 'mock-oracle',
              responseId: null,
              finishReason: 'stop',
              usage: null,
            }),
          },
          'MOCK oracle — NOT an accuracy result',
        )
      : createConfiguredSubtitleOcrEngine(scratch);
    const durationMs = await probe(values.video);
    if (references.some((r) => r.second * 1000 >= durationMs))
      throw new Error('Reference timestamp exceeds supplied video');
    const material = runtime.app.createMaterial({
      title: 'Isolated API audit',
      mediaId: 'audit',
      durationMs,
    }).material;
    await attachVideo(runtime, material.id, values.video, null);
    await mkdir(values.output!, { recursive: true });
    const rows: OcrAuditRow[] = [];
    let extractionMs = 0;
    for (let offset = 0; offset < references.length; offset += batchSize) {
      const batch = references.slice(offset, offset + batchSize);
      const region = { left: 0.04, right: 0.96, top: 0.86, bottom: 1 };
      const t = performance.now();
      // Match the production extractor for consecutive 4-fps batches.
      const consecutive =
        batch.length > 1 && batch.every((r, i) => r.second === batch[0]!.second + i * 0.25);
      const images = consecutive
        ? await videoFrameBatch(
            runtime,
            material.id,
            batch.map((r) => r.second * 1000),
            960,
            region,
          )
        : await Promise.all(
            batch.map((ref) =>
              videoFrame(runtime, material.id, ref.second * 1000, 960, region, undefined, false),
            ),
          );
      extractionMs += performance.now() - t;
      const start = performance.now();
      const result = await engine.recognizeBatch!(images);
      const seconds = (performance.now() - start) / 1000 / batch.length;
      for (const [index, ref] of batch.entries()) {
        const hypothesis = classifyOcrLines(result[index]!, 'english')
          .filter((l) => l.kept)
          .map((l) => l.text)
          .join(' ');
        rows.push({ second: ref.second, reference: ref.reference, hypothesis, seconds });
      }
      ordinal += batch.length;
      await writeFile(
        join(values.output!, 'rows.partial.json'),
        JSON.stringify({ mock: !!values.mock, rows }, null, 2),
      );
      console.log(`${ordinal}/${references.length} frames processed`);
    }
    const report = {
      mode: values.mock ? 'MOCK_NOT_ACCURACY' : 'REAL_API',
      engine: engine.name,
      sourceVideo: resolve(values.video),
      region: { left: 0.04, right: 0.96, top: 0.86, bottom: 1 },
      imagesSent: meter.snapshot().images,
      requests: meter.snapshot().requests,
      extractionMs,
      normalization:
        'lowercase; preserve numbers/contractions; ignore punctuation; empty-frame false positives scored separately',
      batchSize,
      timing:
        batchSize === 1
          ? 'per-image provider wall time, excludes extraction/preparation'
          : 'batch provider wall time divided by image count, not independent per-frame latency',
      summary: scoreOcrRows(rows),
      rows,
    };
    await writeFile(join(values.output!, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report.summary, null, 2));
  } finally {
    meter.restore();
    engine?.close?.();
    runtime.store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await auditSubtitleApi();
  } catch {
    console.error(
      'API audit failed. Check calls.json and rows.partial.json. Upstream error details are deliberately omitted to protect credentials.',
    );
    process.exitCode = 1;
  }
}
