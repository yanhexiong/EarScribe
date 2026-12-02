import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServerForTest as buildServer } from '../../../tests/helpers/server.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServer>>;

async function postMultipart(
  url: string,
  fields: Record<string, string>,
  files: Array<{ name: string; filename: string; bytes: Uint8Array }> = [],
) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const file of files) {
    const bytes = new Uint8Array(file.bytes.byteLength);
    bytes.set(file.bytes);
    form.append(file.name, new Blob([bytes.buffer as ArrayBuffer]), file.filename);
  }
  const request = new Request(`http://localhost${url}`, { method: 'POST', body: form });
  return built.server.inject({
    method: 'POST',
    url,
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}

async function configureOcr() {
  configureTestModels(dir, {
    ocr: { baseURL: 'https://mineru.net/api/v4', model: 'vlm', apiKey: 'test-ocr-key' },
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-ingestion-routes-'));
  built = await buildServer({ dataDir: dir, serveWeb: false });
});

afterEach(async () => {
  await built?.server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('OCR import HTTP route', () => {
  it('queues a configured URL job and stores uploaded documents in the private temp directory', async () => {
    await configureOcr();

    const fromUrl = await postMultipart('/api/v1/imports/ocr', {
      url: 'https://docs.example.test/lesson.pdf',
      title: 'Linked lesson',
      parseMode: 'ocr',
      language: 'en',
    });
    expect(fromUrl.statusCode).toBe(202);
    const urlJob = built.runtime.jobs.get(fromUrl.json().data.jobId)!;
    expect(urlJob.type).toBe('ocr_import');
    expect(urlJob.input).toMatchObject({
      url: 'https://docs.example.test/lesson.pdf',
      title: 'Linked lesson',
      parseMode: 'ocr',
      language: 'en',
    });

    const uploaded = await postMultipart(
      '/api/v1/imports/ocr',
      { title: 'Uploaded lesson', language: 'en' },
      [{ name: 'document', filename: 'lesson.PDF', bytes: new Uint8Array([37, 80, 68, 70]) }],
    );
    expect(uploaded.statusCode).toBe(202);
    const fileJob = built.runtime.jobs.get(uploaded.json().data.jobId)!;
    const uploadFile = String(fileJob.input.uploadFile);
    expect(fileJob.type).toBe('ocr_import');
    expect(fileJob.input).toMatchObject({
      originalName: 'lesson.PDF',
      title: 'Uploaded lesson',
      parseMode: 'auto',
    });
    expect(uploadFile).toMatch(/^ocr-[0-9a-f-]+\.pdf$/u);
    expect(fileJob.input).not.toHaveProperty('bytes');
    expect(JSON.stringify(fileJob.input)).not.toContain('test-ocr-key');
    const uploadPath = join(dir, 'tmp', uploadFile);
    if (process.platform !== 'win32')
      expect(await stat(uploadPath).then((value) => value.mode & 0o777)).toBe(0o600);
    expect(await readFile(uploadPath)).toEqual(Buffer.from([37, 80, 68, 70]));
  });

  it('rejects missing OCR configuration and cleans uploaded files for invalid or conflicting input', async () => {
    const noConfig = await postMultipart('/api/v1/imports/ocr', {}, [
      { name: 'document', filename: 'lesson.pdf', bytes: new Uint8Array([1, 2, 3]) },
    ]);
    expect(noConfig.statusCode).toBe(400);
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);

    await configureOcr();
    const invalidType = await postMultipart('/api/v1/imports/ocr', {}, [
      { name: 'document', filename: 'lesson.txt', bytes: new Uint8Array([1]) },
    ]);
    expect(invalidType.statusCode).toBe(400);
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);

    const conflicting = await postMultipart(
      '/api/v1/imports/ocr',
      { url: 'https://docs.example.test/lesson.pdf' },
      [{ name: 'document', filename: 'lesson.pdf', bytes: new Uint8Array([1, 2, 3]) }],
    );
    expect(conflicting.statusCode).toBe(400);
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
    expect(built.runtime.jobs.list()).toHaveLength(0);
  });

  it('marks cancelled remote OCR work, hides signed upload URLs in API and backup output', async () => {
    await configureOcr();
    const queued = await postMultipart('/api/v1/imports/ocr', {
      url: 'https://docs.example.test/lesson.pdf',
    });
    expect(queued.statusCode).toBe(202);
    const jobId = queued.json().data.jobId as string;
    built.runtime.jobs.update(jobId, {
      checkpoints: {
        externalPending: true,
        ocrTaskRef: {
          provider: 'mineru',
          mode: 'upload',
          batchId: 'batch-1',
          uploadUrl: 'https://upload.example.test/put?signature=private-capability',
          fileName: 'lesson.pdf',
          uploadStarted: true,
          uploadComplete: false,
        },
      },
    });

    const cancelled = await built.server.inject({
      method: 'POST',
      url: `/api/v1/jobs/${jobId}/cancel`,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().data.stage).toContain('已提交的 OCR 可能仍在服务端处理');
    expect(cancelled.body).not.toContain('private-capability');
    expect((await built.server.inject('/api/v1/jobs')).body).not.toContain('private-capability');
    expect(built.runtime.jobs.get(jobId)?.checkpoints.ocrTaskRef).toHaveProperty('uploadUrl');

    const backup = await built.runtime.backups.create();
    const archive = await JSZip.loadAsync(await readFile(join(dir, 'backups', backup.filename)));
    const manifest = await archive.file('manifest.json')!.async('string');
    expect(manifest).not.toContain('private-capability');
    expect(manifest).not.toContain('uploadUrl');
  });
});
