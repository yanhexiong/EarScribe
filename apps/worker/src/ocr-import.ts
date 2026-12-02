import { unlink } from 'node:fs/promises';
import type { TextParserPort } from '@listening/materials';
import type { Runtime, Job } from '@listening/runtime';
import {
  commitOcrResult,
  prepareOcrImportSource,
  runOcrExtraction,
  type OcrImportContext,
} from './ocr-import-stages.js';

export async function importOcr(runtime: Runtime, job: Job, parser: TextParserPort) {
  const controller = new AbortController();
  const cancellationPoll = setInterval(() => {
    try {
      runtime.jobs.assertActive(job.id, job.runId);
    } catch {
      controller.abort(new DOMException('Job is no longer active.', 'AbortError'));
    }
  }, 250);

  const context: OcrImportContext = { runtime, job, parser, signal: controller.signal };
  try {
    const source = await prepareOcrImportSource(context);
    const ocrResult = await runOcrExtraction(context, source);
    if (source.uploadPath) await unlink(source.uploadPath).catch(() => undefined);
    return await commitOcrResult(context, source, ocrResult);
  } finally {
    clearInterval(cancellationPoll);
  }
}
