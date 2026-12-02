import { runtimeRecordDecoders } from '@listening/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { createDefaultTextParser } from '@listening/materials';
import { assertPublicUrl } from '@listening/sources';
import { type Runtime } from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
import { importOcr } from './ocr-import.js';

let runtime: Runtime;
let dir: string;

async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'listening-ocr-'));
  runtime = await createRuntime(dir);
}

async function configureOcr() {
  configureTestModels(dir, { ocr: { apiKey: 'test-ocr-secret' } });
}

async function markdownArchive(markdown: string) {
  const zip = new JSZip();
  zip.file('result/full.md', markdown);
  return zip.generateAsync({ type: 'nodebuffer' });
}

function byteResponse(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Response(copy.buffer as ArrayBuffer);
}

function json(payload: unknown) {
  return new Response(JSON.stringify(payload), {
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (runtime) runtime.store.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('OCR import jobs', () => {
  it('uploads through MinerU and creates a draft without audio while preserving OCR Markdown', async () => {
    await setup();
    await configureOcr();
    const temporaryName = 'ocr-fixture.pdf';
    const temporaryPath = join(dir, 'tmp', temporaryName);
    await writeFile(temporaryPath, Buffer.from('%PDF-fixture'));
    const markdown = '# A lesson\n\nThe learner can hear **a complete sentence** clearly.';
    const zip = await markdownArchive(markdown);
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input);
      calls.push({ url: url.toString(), init });
      if (url.pathname === '/api/v4/file-urls/batch')
        return json({
          code: 0,
          msg: 'ok',
          data: { batch_id: 'batch-import', file_urls: ['https://upload.test/signed?sig=hidden'] },
        });
      if (url.origin === 'https://upload.test') return new Response(null, { status: 200 });
      if (url.pathname.endsWith('/extract-results/batch/batch-import'))
        return json({
          code: 0,
          data: {
            extract_result: [
              {
                file_name: 'lesson.pdf',
                state: 'done',
                data_id: 'doc-1',
                full_zip_url: 'https://cdn.test/import.zip',
              },
            ],
          },
        });
      if (url.toString() === 'https://cdn.test/import.zip') return byteResponse(zip);
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const job = runtime.jobs.enqueue('ocr_import', {
      uploadFile: temporaryName,
      originalName: 'lesson.pdf',
      title: 'A lesson',
      language: 'en',
      parseMode: 'ocr',
    });
    const claimed = runtime.jobs.claim()!;

    const output = await importOcr(runtime, claimed, createDefaultTextParser());

    expect(output).toMatchObject({
      sourceUrl: null,
      needsReview: true,
      ocr: { engine: 'mineru', model: 'pipeline', dataId: 'doc-1' },
    });
    const material = runtime.store.readFullSnapshot().materials[0]!;
    expect(material).toMatchObject({
      id: output.materialId,
      title: 'A lesson',
      source: 'ocr_import',
      sourceUrl: null,
      mediaId: null,
      durationMs: null,
    });
    const detail = runtime.app.getMaterialDetail(material.id);
    expect(detail.revision).toMatchObject({ status: 'draft', publishedAt: null });
    expect(detail.revision?.correctedText).toContain(
      'The learner can hear a complete sentence clearly.',
    );
    expect(detail.revision?.correctedText).not.toContain('#');
    const document = runtime.store.get(
      'documents',
      detail.revision!.id,
      runtimeRecordDecoders.documents,
    )!;
    expect(document).toMatchObject({ ocrMetadata: { engine: 'mineru', dataId: 'doc-1' } });
    const original = runtime.store.get(
      'originalDocuments',
      detail.revision!.id,
      runtimeRecordDecoders.originalDocuments,
    )!;
    expect(original.originalName).toBe('lesson.pdf.ocr.md');
    expect(await readFile(join(dir, 'documents', original.filename), 'utf8')).toBe(markdown);
    await expect(access(temporaryPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(runtime.store.readFullSnapshot().materials[0]?.mediaId).toBeNull();
    const checkpoints = runtime.jobs.get(job.id)!.checkpoints;
    expect(checkpoints.ocrTaskRef).toMatchObject({ batchId: 'batch-import', uploadComplete: true });
    expect(JSON.stringify(checkpoints.ocrResult)).not.toContain('sig=hidden');
    expect(
      calls
        .filter(
          ({ url }) => url.startsWith('https://upload.test') || url.startsWith('https://cdn.test'),
        )
        .every(({ init }) => !new Headers(init.headers).has('authorization')),
    ).toBe(true);
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer test-ocr-secret');
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ model_version: 'pipeline' });
  });

  it('requires OCR credentials before reading or submitting work', async () => {
    await setup();
    const temporaryName = 'ocr-waiting.pdf';
    const temporaryPath = join(dir, 'tmp', temporaryName);
    await writeFile(temporaryPath, Buffer.from('%PDF-fixture'));
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const job = runtime.jobs.enqueue('ocr_import', { uploadFile: temporaryName });

    await expect(
      importOcr(runtime, runtime.jobs.claim()!, createDefaultTextParser()),
    ).rejects.toThrow('MinerU 文档解析服务 API Key');
    expect(fetcher).not.toHaveBeenCalled();
    await expect(access(temporaryPath)).resolves.toBeUndefined();
    expect(runtime.store.readFullSnapshot().materials).toHaveLength(0);
    expect(runtime.jobs.get(job.id)?.checkpoints.externalPending).toBeUndefined();
  });

  it('rejects local URL inputs before asking MinerU to fetch them', async () => {
    await setup();
    await configureOcr();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const job = runtime.jobs.enqueue('ocr_import', { url: 'http://127.0.0.1/private.pdf' });

    await expect(
      importOcr(runtime, runtime.jobs.claim()!, createDefaultTextParser()),
    ).rejects.toThrow('HTTPS');
    expect(fetcher).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().materials).toHaveLength(0);
    expect(runtime.jobs.get(job.id)?.checkpoints.ocrTaskRef).toBeUndefined();
  });

  it('shares safe-fetch public DNS validation without requesting the source document', async () => {
    await setup();
    const lookupAll = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    await expect(
      assertPublicUrl('https://docs.example.test/lesson.pdf', { lookupAll }),
    ).resolves.toBe('https://docs.example.test/lesson.pdf');
    expect(lookupAll).toHaveBeenCalledWith('docs.example.test');
    await expect(
      assertPublicUrl('https://docs.example.test/private.pdf', {
        lookupAll: async () => [{ address: '10.0.0.8', family: 4 }],
      }),
    ).rejects.toMatchObject({ kind: 'private_address' });
  });

  it('uses a safely checkpointed OCR result after the temporary upload has been removed', async () => {
    await setup();
    await configureOcr();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const job = runtime.jobs.enqueue('ocr_import', {
      uploadFile: 'ocr-already-cleaned.pdf',
      originalName: 'lesson.pdf',
    });
    const firstClaim = runtime.jobs.claim()!;
    runtime.jobs.checkpoint(
      job.id,
      'ocrResult',
      {
        markdown: '# Retry lesson\n\nThe saved OCR result should be reused.',
        plaintext: 'Retry lesson\n\nThe saved OCR result should be reused.',
        metadata: {
          engine: 'mineru',
          model: 'vlm',
          dataId: 'saved-data-id',
          fileName: 'lesson.pdf',
          archiveEntries: ['result/full.md'],
        },
      },
      firstClaim.runId,
    );
    const claimed = runtime.jobs.get(job.id)!;

    const output = await importOcr(runtime, claimed, createDefaultTextParser());

    expect(fetcher).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().materials[0]?.id).toBe(output.materialId);
    expect(runtime.app.getMaterialDetail(output.materialId).revision?.correctedText).toContain(
      'The saved OCR result should be reused.',
    );
  });

  it('checkpoints before PUT and resumes by polling after an upload response is lost', async () => {
    await setup();
    await configureOcr();
    const temporaryName = 'ocr-lost-response.pdf';
    await writeFile(join(dir, 'tmp', temporaryName), Buffer.from('%PDF-fixture'));
    const job = runtime.jobs.enqueue('ocr_import', {
      uploadFile: temporaryName,
      originalName: 'lesson.pdf',
    });
    const calls: Array<{ url: string; method: string }> = [];
    let uploadAttempts = 0;
    const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input);
      const method = init.method ?? 'GET';
      calls.push({ url: url.toString(), method });
      if (url.pathname === '/api/v4/file-urls/batch')
        return json({
          code: 0,
          data: {
            batch_id: 'batch-lost-response',
            file_urls: ['https://upload.test/one-use-url'],
          },
        });
      if (url.origin === 'https://upload.test') {
        uploadAttempts += 1;
        throw new TypeError('connection closed after remote accepted the PUT');
      }
      if (url.pathname.endsWith('/extract-results/batch/batch-lost-response'))
        return json({
          code: 0,
          data: {
            extract_result: [{ file_name: 'lesson.pdf', state: 'waiting-file' }],
          },
        });
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);

    const firstClaim = runtime.jobs.claim()!;
    await expect(importOcr(runtime, firstClaim, createDefaultTextParser())).rejects.toThrow(
      /OCR service could not be reached/u,
    );
    expect(runtime.jobs.get(job.id)?.checkpoints.ocrTaskRef).toMatchObject({
      batchId: 'batch-lost-response',
      uploadStarted: true,
      uploadComplete: false,
    });
    expect(uploadAttempts).toBe(1);

    runtime.jobs.update(job.id, { status: 'queued', runId: undefined, leaseUntil: undefined });
    const retryClaim = runtime.jobs.claim()!;
    await expect(importOcr(runtime, retryClaim, createDefaultTextParser())).rejects.toThrow(
      /will not be uploaded again automatically/u,
    );
    expect(uploadAttempts).toBe(1);
    expect(calls.filter(({ url }) => url.endsWith('/file-urls/batch'))).toHaveLength(1);
    expect(
      calls.filter(
        ({ url }) => new URL(url).pathname === '/api/v4/extract-results/batch/batch-lost-response',
      ),
    ).toHaveLength(1);
  });

  it('does not create a material after cancellation while a remote task may continue', async () => {
    await setup();
    await configureOcr();
    const temporaryName = 'ocr-cancel.pdf';
    const temporaryPath = join(dir, 'tmp', temporaryName);
    await writeFile(temporaryPath, Buffer.from('%PDF-fixture'));
    const job = runtime.jobs.enqueue('ocr_import', { uploadFile: temporaryName });
    const claimed = runtime.jobs.claim()!;
    const fetcher = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.pathname === '/api/v4/file-urls/batch')
        return json({
          code: 0,
          data: { batch_id: 'batch-cancel', file_urls: ['https://upload.test/cancel'] },
        });
      if (url.origin === 'https://upload.test') return new Response(null, { status: 200 });
      if (url.pathname.endsWith('/extract-results/batch/batch-cancel')) {
        runtime.jobs.cancel(job.id);
        return json({
          code: 0,
          data: { extract_result: [{ file_name: 'ocr-cancel.pdf', state: 'running' }] },
        });
      }
      throw new Error(`Unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);

    await expect(importOcr(runtime, claimed, createDefaultTextParser())).rejects.toThrow(
      /cancelled locally/u,
    );
    expect(runtime.jobs.get(job.id)?.status).toBe('cancelled');
    expect(runtime.store.readFullSnapshot().materials).toHaveLength(0);
    await expect(access(temporaryPath)).resolves.toBeUndefined();
  });
});
